//! Exercise the linked router and adapter with an in-memory store and a fixture gateway.

#[path = "../src/cuemesh_host/live_diagnostics.rs"]
mod live_diagnostics;

use axum::body::{to_bytes, Body};
use axum::http::{Request, StatusCode};
use cuemesh_core::Directory;
use cuemesh_manifest::{ManifestSet, TeamManifest};
use cuemesh_persist::{SqliteStore, Store};
use cuemesh_server::{router, AppState};
use std::sync::Arc;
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

#[tokio::test(flavor = "current_thread")]
async fn bound_admission_checks_the_linked_gateway_before_negotiation() {
    use axum::routing::{get, post};
    use axum::{Json, Router};
    use serde_json::{json, Value};
    use std::sync::atomic::{AtomicUsize, Ordering};

    const ID: &str = "142aeb98-1111-4111-8111-111111111111";
    const OTHER: &str = "142aeb98-2222-4222-8222-222222222222";
    let mode = Arc::new(AtomicUsize::new(0));
    let registry = mode.clone();
    let diagnostics = mode.clone();
    let probes = Arc::new(AtomicUsize::new(0));
    let calls = probes.clone();
    let gateway = Router::new()
        .route(
            "/v1/instances",
            get(move || {
                let mode = registry.load(Ordering::SeqCst);
                async move {
                    let row = json!({
                        "instance_id": ID, "instance_short": "142aeb98", "dcc_type": "maya",
                        "host": "127.0.0.1", "host_pid": 123, "status": "available",
                        "stale": mode == 3
                    });
                    let mut rows = vec![row.clone()];
                    if mode == 4 {
                        rows.push(row);
                    }
                    Json(json!({ "instances": rows }))
                }
            }),
        )
        .route(
            "/v1/call",
            post(move |Json(body): Json<Value>| {
                let mode = diagnostics.load(Ordering::SeqCst);
                calls.fetch_add(1, Ordering::SeqCst);
                async move {
                    assert_eq!(
                        body["tool_slug"],
                        "maya.142aeb98.dcc_diagnostics__get_instance_info"
                    );
                    assert_eq!(body["arguments"], json!({}));
                    if mode == 1 {
                        return (
                            StatusCode::NOT_FOUND,
                            Json(json!({ "code": "unknown-slug", "error": "unknown-slug" })),
                        );
                    }
                    let id = if mode == 2 { OTHER } else { ID };
                    (
                        StatusCode::OK,
                        Json(json!({
                            "request_id": "fixture", "output": { "success": true },
                            "_meta": { "dcc": { "instance_id": id, "dcc_type": "maya", "host_pid": 123 } }
                        })),
                    )
                }
            }),
        );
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
    let verify = live_diagnostics::verifier(&state);
    let target = |pid| {
        serde_json::from_value(json!({ "app": "maya", "instanceId": ID, "pid": pid })).unwrap()
    };
    assert_eq!(verify(target(123)).await, Ok(()));
    for (variant, code) in [
        (1, "dcc_live_unsupported"),
        (2, "dcc_live_unsupported"),
        (3, "dcc_target_changed"),
        (4, "dcc_target_changed"),
    ] {
        mode.store(variant, Ordering::SeqCst);
        assert_eq!(verify(target(123)).await, Err(code));
    }
    mode.store(0, Ordering::SeqCst);
    assert_eq!(verify(target(124)).await, Err("dcc_target_changed"));
    assert_eq!(verify(target(0)).await, Err("dcc_target_invalid"));
    assert_eq!(probes.load(Ordering::SeqCst), 3);
    server.abort();
    let _ = server.await;
}
