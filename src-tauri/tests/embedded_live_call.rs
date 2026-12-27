//! Exercise the linked router and adapter with an in-memory store and a fixture gateway.

#[path = "../src/cuemesh_host/live_diagnostics.rs"]
mod live_diagnostics;

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use cuemesh_core::Directory;
use cuemesh_manifest::{ManifestSet, TeamManifest};
use cuemesh_persist::{SqliteStore, Store};
use cuemesh_server::{router, AppState};
use serde_json::{json, Value};
use std::sync::{Arc, Mutex};
use tower::ServiceExt;

#[tokio::test(flavor = "current_thread")]
async fn embedded_server_recognizes_live_task_interrupts() {
    let directory = Directory::new(ManifestSet {
        team: TeamManifest::default(),
        files: Vec::new(),
    });
    let store = Arc::new(SqliteStore::open_memory().unwrap());
    store.migrate().await.unwrap();
    let state = AppState::new(directory, store, "local", "127.0.0.1:0", None).unwrap();
    let request = Request::post("/api/v1/live/sessions/missing-demo-call/interrupt")
        .body(Body::empty())
        .unwrap();
    let response = router(state).oneshot(request).await.unwrap();

    // Both revisions advertise 0.13.0. Only the interrupt handler can return
    // a structured error for this call instead of the web fallback.
    assert_eq!(response.status(), StatusCode::NOT_FOUND);
    let bytes = to_bytes(response.into_body(), 4096).await.unwrap();
    let error: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(error["code"], "not_found");
    assert!(error["error"]
        .as_str()
        .unwrap()
        .contains("missing-demo-call"));
}

const ID: &str = "142aeb98-1111-4111-8111-111111111111";
const OTHER: &str = "142aeb98-2222-4222-8222-222222222222";
const DIAGNOSTICS: &str = "maya.142aeb98.dcc_diagnostics__get_instance_info";
const SCENE: &str = "maya.142aeb98.maya_scene__get_session_info";
const CHANGED: Result<(), &str> = Err("dcc_target_changed");
const UNCONFIRMED: Result<(), &str> = Err("dcc_target_unconfirmed");
const UNSUPPORTED: Result<(), &str> = Err("dcc_live_unsupported");

fn registration() -> Value {
    json!({
        "instance_id": ID, "instance_short": "142aeb98", "dcc_type": "maya",
        "host": "127.0.0.1", "host_pid": 123, "pid": 900, "status": "available",
        "stale": false, "launch_id": "original"
    })
}

fn receipt() -> Value {
    json!({
        "request_id": "fixture", "output": { "success": true },
        "_meta": { "dcc": { "instance_id": ID, "dcc_type": "maya", "host_pid": 123 } }
    })
}

struct Gateway {
    rows: Vec<Value>,
    after_probe: Option<Vec<Value>>,
    diagnostics: (StatusCode, Value),
    scene: Value,
}

impl Default for Gateway {
    fn default() -> Self {
        Self {
            rows: vec![registration()],
            after_probe: None,
            diagnostics: (StatusCode::OK, receipt()),
            scene: receipt(),
        }
    }
}

impl Gateway {
    async fn verify(self, pid: u32, expected_tools: &[&str]) -> Result<(), &'static str> {
        use axum::routing::{get, post};
        use axum::{Json, Router};

        let calls = Arc::new(Mutex::new(Vec::new()));
        let observed = calls.clone();
        let unexpected = calls.clone();
        let registry = calls.clone();
        let gateway = Router::new()
            .route(
                "/v1/instances",
                get(move || {
                    let rows = if registry.lock().unwrap().is_empty() {
                        &self.rows
                    } else {
                        self.after_probe.as_ref().unwrap_or(&self.rows)
                    };
                    let response = json!({ "instances": rows });
                    async move { Json(response) }
                }),
            )
            .route(
                "/v1/call",
                post(move |Json(body): Json<Value>| {
                    let (status, reply) = if body["tool_slug"] == SCENE {
                        (StatusCode::OK, self.scene.clone())
                    } else {
                        self.diagnostics.clone()
                    };
                    observed.lock().unwrap().push(body);
                    async move { (status, Json(reply)) }
                }),
            )
            .fallback(move |uri: axum::http::Uri| async move {
                unexpected.lock().unwrap().push(json!(uri.path()));
                StatusCode::NOT_FOUND
            });
        let socket = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", socket.local_addr().unwrap());
        let server = tokio::spawn(async move { axum::serve(socket, gateway).await.unwrap() });
        let store = Arc::new(SqliteStore::open_memory().unwrap());
        store.migrate().await.unwrap();
        let directory = Directory::new(ManifestSet {
            team: TeamManifest::default(),
            files: Vec::new(),
        });
        let state = AppState::new(directory, store, "local", "127.0.0.1:0", None)
            .unwrap()
            .with_dcc_mcp_url(url)
            .unwrap();
        let target = serde_json::from_value(json!({
            "app": "maya", "instanceId": ID, "pid": pid
        }))
        .unwrap();
        let outcome = live_diagnostics::verifier(&state)(target).await;
        server.abort();
        let _ = server.await;
        let expected: Vec<_> = expected_tools
            .iter()
            .map(|slug| json!({ "tool_slug": slug, "arguments": {}, "response_format": "json" }))
            .collect();
        assert_eq!(*calls.lock().unwrap(), expected);
        outcome
    }
}

#[tokio::test(flavor = "current_thread")]
async fn bound_admission_checks_the_linked_gateway_before_negotiation() {
    assert_eq!(Gateway::default().verify(123, &[DIAGNOSTICS]).await, Ok(()));
    let mut legacy = Gateway::default();
    legacy.diagnostics.1["_meta"]["dcc"] = json!({"instance_id": ID, "dcc_type": "maya"});
    legacy.diagnostics.1["output"] = json!({
        "success": true, "dcc_name": "maya", "instance_uuid": ID, "dcc_pid": 123, "adapter_pid": 900
    });
    assert_eq!(legacy.verify(123, &[DIAGNOSTICS]).await, Ok(()));

    for (status, reply) in [
        (
            StatusCode::NOT_FOUND,
            json!({"code":"unknown-slug","error":"unknown-slug"}),
        ),
        (StatusCode::FORBIDDEN, json!({"error":"policy-denied"})),
        (StatusCode::OK, json!({"output":{"success":true}})),
        (StatusCode::OK, json!({"error":"unknown-action"})),
        (
            StatusCode::OK,
            json!({"_meta":{"dcc":{"instance_id":ID}}, "isError":true}),
        ),
        (
            StatusCode::OK,
            json!({"_meta":{"dcc":{"instance_id":OTHER}}}),
        ),
        (
            StatusCode::OK,
            json!({"_meta":{"dcc":{"instance_id":ID}}, "output":{"success":false}}),
        ),
    ] {
        let gateway = Gateway {
            diagnostics: (status, reply),
            ..Gateway::default()
        };
        assert_eq!(gateway.verify(123, &[DIAGNOSTICS]).await, UNSUPPORTED);
    }
}

#[tokio::test(flavor = "current_thread")]
async fn a_matching_uuid_cannot_hide_another_host_or_a_revoked_receipt() {
    for (path, value) in [
        ("/_meta/dcc/dcc_type", json!("blender")),
        ("/_meta/dcc/host_pid", json!(456)),
        ("/_meta/dcc/host_pid", json!("123")),
        ("/_meta/dcc/instance_short", json!("00000000")),
        ("/_meta/dcc/revoked", json!(true)),
        ("/_meta/dcc/stale", json!(true)),
        ("/_meta/dcc/launch_id", json!("replaced")),
        ("/output/dcc_name", json!("blender")),
        ("/output/dcc_pid", json!(456)),
        ("/output/instance_uuid", json!(OTHER)),
        ("/dcc_pid", json!(456)),
    ] {
        let mut gateway = Gateway::default();
        let (parent, field) = path.rsplit_once('/').unwrap();
        gateway.diagnostics.1.pointer_mut(parent).unwrap()[field] = value;
        assert_eq!(
            gateway.verify(123, &[DIAGNOSTICS]).await,
            UNCONFIRMED,
            "{path}"
        );
    }
}

#[tokio::test(flavor = "current_thread")]
async fn invalid_or_ambiguous_registrations_never_dispatch() {
    assert_eq!(
        Gateway::default().verify(0, &[]).await,
        Err("dcc_target_invalid")
    );
    assert_eq!(Gateway::default().verify(124, &[]).await, CHANGED);
    for (field, value) in [
        ("stale", json!(true)),
        ("revoked", json!(true)),
        ("host", json!("192.0.2.1")),
        ("lifecycle", json!({"host_pid": 456})),
        ("lifecycle", json!({"host_pid": 123, "dcc_pid": 456})),
        ("instance_status", json!({"status": "stale"})),
        ("instance_short", json!("142aeb98.other")),
    ] {
        let mut gateway = Gateway::default();
        gateway.rows[0][field] = value;
        assert_eq!(gateway.verify(123, &[]).await, CHANGED, "{field}");
    }
    for (field, value) in [
        ("instance_id", ID),
        ("instance_id", OTHER),
        ("dcc_type", "blender"),
    ] {
        let mut duplicate = registration();
        duplicate[field] = json!(value);
        let gateway = Gateway {
            rows: vec![registration(), duplicate],
            ..Gateway::default()
        };
        assert_eq!(gateway.verify(123, &[]).await, CHANGED);
    }
}

#[tokio::test(flavor = "current_thread")]
async fn rechecks_the_same_registration_after_diagnostics() {
    for (field, value) in [
        ("launch_id", json!("replacement")),
        ("host_pid", json!(456)),
        ("status", json!("unreachable")),
        ("stale", json!(true)),
        ("revoked", json!(true)),
    ] {
        let mut changed = registration();
        changed[field] = value;
        let gateway = Gateway {
            after_probe: Some(vec![changed]),
            ..Gateway::default()
        };
        assert_eq!(
            gateway.verify(123, &[DIAGNOSTICS]).await,
            CHANGED,
            "{field}"
        );
    }
}

#[tokio::test(flavor = "current_thread")]
async fn only_a_confirmed_adapter_fallback_can_admit_a_call() {
    let fallback = || {
        let mut gateway = Gateway::default();
        gateway.diagnostics.1["error"] = json!("unknown-action");
        gateway.diagnostics.1["success"] = json!(false);
        gateway
    };
    assert_eq!(fallback().verify(123, &[DIAGNOSTICS, SCENE]).await, Ok(()));
    let mut gateway = fallback();
    gateway.diagnostics.1["_meta"]["dcc"]["host_pid"] = json!(456);
    assert_eq!(gateway.verify(123, &[DIAGNOSTICS]).await, UNCONFIRMED);
    let mut gateway = fallback();
    gateway.after_probe = Some(vec![]);
    assert_eq!(gateway.verify(123, &[DIAGNOSTICS]).await, CHANGED);
    let mut unloaded = fallback();
    unloaded.scene = json!({"error": "skill-not-loaded", "_meta":{"dcc":{"instance_id":ID}}});
    assert_eq!(
        unloaded.verify(123, &[DIAGNOSTICS, SCENE]).await,
        UNSUPPORTED
    );
    let mut gateway = fallback();
    gateway.scene["_meta"]["dcc"]["dcc_type"] = json!("blender");
    assert_eq!(
        gateway.verify(123, &[DIAGNOSTICS, SCENE]).await,
        UNCONFIRMED
    );
}
