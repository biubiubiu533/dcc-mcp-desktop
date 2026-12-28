//! Verify the embedded CueMesh surface bridge routes linked into Desktop:
//! snapshot fields, theme/panel action allowlisting, and receipt round-trip by `actionId`.

use axum::body::{to_bytes, Body};
use axum::http::{header, Request, StatusCode};
use axum::Router;
use cuemesh_core::Directory;
use cuemesh_manifest::{ManifestSet, TeamManifest};
use cuemesh_persist::{SqliteStore, Store};
use cuemesh_server::{router, AppState};
use serde_json::{json, Value};
use std::sync::Arc;
use tower::ServiceExt;

async fn send_json(
    app: &Router,
    method: &str,
    path: &str,
    body: Option<Value>,
) -> (StatusCode, Value) {
    let mut builder = Request::builder().method(method).uri(path);
    let req_body = match body {
        Some(value) => {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Body::from(serde_json::to_vec(&value).unwrap())
        }
        None => Body::empty(),
    };
    let response = app
        .clone()
        .oneshot(builder.body(req_body).unwrap())
        .await
        .unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), 64 * 1024).await.unwrap();
    let parsed = if bytes.is_empty() {
        Value::Null
    } else {
        serde_json::from_slice(&bytes).unwrap_or(Value::Null)
    };
    (status, parsed)
}

async fn test_router() -> Router {
    let directory = Directory::new(ManifestSet {
        team: TeamManifest::default(),
        files: Vec::new(),
    });
    let store = Arc::new(SqliteStore::open_memory().unwrap());
    store.migrate().await.unwrap();
    let state = AppState::new(directory, store, "local", "127.0.0.1:0", None).unwrap();
    router(state)
}

#[tokio::test(flavor = "current_thread")]
async fn embedded_surface_bridge_persists_state_and_reads_back_action_receipts() {
    let app = test_router().await;

    let (status, _) = send_json(
        &app,
        "POST",
        "/api/v1/client/state",
        Some(json!({
            "clientId": "dcc-mcp-desktop",
            "appName": "DCC Buddy",
            "sidebarCollapsed": false,
            "rightPaneCollapsed": false,
            "themePreference": "system",
            "effectiveTheme": "dark",
            "actionCatalogVersion": "1.1.0",
            "actionCatalog": [
                { "id": "get_appearance", "callable": true },
                { "id": "set_appearance", "callable": true },
                { "id": "collapse_side_panels", "callable": true }
            ]
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);

    let (status, state_body) = send_json(&app, "GET", "/api/v1/client/state", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(state_body["state"]["themePreference"], "system");
    assert_eq!(state_body["state"]["effectiveTheme"], "dark");
    assert_eq!(state_body["state"]["actionCatalogVersion"], "1.1.0");

    // Invalid theme must be rejected at the embedded server boundary.
    let (status, _) = send_json(
        &app,
        "POST",
        "/api/v1/client/actions",
        Some(json!({ "action": "set_appearance", "params": { "theme": "neon" } })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Dispatch, post receipt, and read back by actionId for each core action.
    let cases = vec![
        (
            "get_appearance",
            json!({}),
            json!({ "preference": "system", "effectiveTheme": "dark", "source": "system" }),
        ),
        (
            "set_appearance",
            json!({ "theme": "light" }),
            json!({ "preference": "light", "effectiveTheme": "light", "source": "user" }),
        ),
        (
            "collapse_side_panels",
            json!({ "left": true, "right": true }),
            json!({
                "leftCollapsed": true,
                "rightCollapsed": true,
                "leftOk": true,
                "rightOk": true,
                "partialFailure": false,
                "tabsPreserved": true,
                "liveCallPreserved": true
            }),
        ),
    ];

    for (action, params, result) in cases {
        let (status, dispatched) = send_json(
            &app,
            "POST",
            "/api/v1/client/actions",
            Some(json!({ "action": action, "params": params })),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "dispatch {action}");
        let action_id = dispatched["event"]["id"].as_str().unwrap().to_string();
        let seq = dispatched["event"]["seq"].as_u64().unwrap();

        let (status, _) = send_json(
            &app,
            "POST",
            "/api/v1/client/actions/result",
            Some(json!({
                "actionId": action_id,
                "seq": seq,
                "action": action,
                "ok": true,
                "result": result
            })),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "post receipt {action}");

        let (status, fetched) = send_json(
            &app,
            "GET",
            &format!("/api/v1/client/actions/{action_id}/result"),
            None,
        )
        .await;
        assert_eq!(status, StatusCode::OK, "get receipt {action}");
        let receipt = &fetched["result"];
        assert_eq!(receipt["actionId"], action_id);
        assert_eq!(receipt["seq"], seq);
        assert_eq!(receipt["action"], action);
        assert_eq!(receipt["ok"], true);
        assert_eq!(receipt["result"], result);
    }
}

#[tokio::test(flavor = "current_thread")]
async fn linked_router_binds_private_snapshots_to_the_subscribed_window() {
    let app = test_router().await;
    let stream = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/api/v1/client/actions/stream?after=0&clientId=review")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(stream.status(), StatusCode::OK);
    let proof = stream.headers().get("x-cuemesh-surface").unwrap();
    assert_eq!(proof.as_bytes().len(), 32);
    assert_eq!(stream.headers()[header::CACHE_CONTROL], "no-store");
    let snapshot = json!({
        "clientId": "review", "activeAgentId": "lead", "activeSessionId": "a",
        "actionCatalogVersion": "1.1.0", "supportedActions": ["query_library"]
    });
    let (status, _) = send_json(&app, "POST", "/api/v1/client/state", Some(snapshot.clone())).await;
    assert_eq!(status, StatusCode::FORBIDDEN);
    let request = Request::builder()
        .method("POST")
        .uri("/api/v1/client/state")
        .header(header::CONTENT_TYPE, "application/json")
        .header("x-cuemesh-surface", proof)
        .body(Body::from(snapshot.to_string()))
        .unwrap();
    let saved = app.clone().oneshot(request).await.unwrap();
    assert_eq!(saved.status(), StatusCode::OK);
    let (_, state) = send_json(&app, "GET", "/api/v1/client/state", None).await;
    assert_eq!(state["state"]["supportedActions"], json!(["query_library"]));
    assert!(!state.to_string().contains(proof.to_str().unwrap()));

    // Only an authorized MCP turn can originate this operation.
    let (status, _) = send_json(
        &app,
        "POST",
        "/api/v1/client/actions",
        Some(json!({
            "action": "query_library", "targetClientId": "review",
            "agentId": "lead", "sessionId": "a", "params": {}
        })),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
}

#[tokio::test(flavor = "current_thread")]
async fn every_advertised_operation_dispatches_through_the_linked_server() {
    let app = test_router().await;
    let contract: Value =
        serde_json::from_str(include_str!("../../src/lib/cueMeshSurface.json")).unwrap();
    let (status, empty) = send_json(&app, "GET", "/api/v1/client/state", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(empty.get("state"), Some(&Value::Null));

    for id in contract["actions"].as_array().unwrap() {
        let action = id.as_str().unwrap();
        let examples: Vec<Value> = match action {
            "open_url" => vec![json!({"url": "https://example.invalid/"})],
            "open_file" => vec![json!({"file_path": "sample.txt"})],
            "open_report" => vec![json!({"markdown": "# Sample"})],
            "open_artifact" => vec![json!({"artifact_id": "sample"})],
            "open_session_tab" => vec![json!({"session_id": "sample"})],
            "navigate_view" => contract["views"]
                .as_array()
                .unwrap()
                .iter()
                .map(|view| json!({"view": view}))
                .collect(),
            "switch_workspace_mode" => contract["modes"]
                .as_array()
                .unwrap()
                .iter()
                .map(|mode| json!({"mode": mode}))
                .collect(),
            "set_appearance" => ["light", "dark", "system"]
                .iter()
                .map(|theme| json!({"theme": theme}))
                .collect(),
            _ => vec![json!({})],
        };
        for params in examples {
            let (status, reply) = send_json(
                &app,
                "POST",
                "/api/v1/client/actions",
                Some(json!({ "action": action, "params": params })),
            )
            .await;
            assert_eq!(status, StatusCode::OK, "{action} {params}");
            assert_eq!(reply["event"]["action"], action);
            assert_eq!(reply["deliveredSubscribers"], 0);
            let id = reply["event"]["id"].as_str().unwrap();
            let (status, _) = send_json(
                &app,
                "GET",
                &format!("/api/v1/client/actions/{id}/result"),
                None,
            )
            .await;
            assert_eq!(status, StatusCode::NOT_FOUND, "dispatch is not a receipt");
        }
    }
}

#[tokio::test(flavor = "current_thread")]
async fn wrong_or_oversized_receipts_do_not_replace_a_valid_result() {
    let app = test_router().await;
    let (_, reply) = send_json(
        &app,
        "POST",
        "/api/v1/client/actions",
        Some(json!({ "action": "get_appearance", "params": {} })),
    )
    .await;
    let event = &reply["event"];
    let path = "/api/v1/client/actions/result";
    let receipt = json!({
        "actionId": event["id"], "seq": event["seq"], "action": event["action"],
        "ok": true, "result": { "effectiveTheme": "dark" }
    });
    let (status, _) = send_json(&app, "POST", path, Some(receipt.clone())).await;
    assert_eq!(status, StatusCode::OK);
    for (field, value) in [
        ("seq", json!(event["seq"].as_u64().unwrap() + 1)),
        ("action", json!("set_appearance")),
        ("result", json!({ "text": "a".repeat(64 * 1024) })),
    ] {
        let mut invalid = receipt.clone();
        invalid[field] = value;
        let (status, _) = send_json(&app, "POST", path, Some(invalid)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{field}");
    }
    let id = event["id"].as_str().unwrap();
    let (status, stored) = send_json(
        &app,
        "GET",
        &format!("/api/v1/client/actions/{id}/result"),
        None,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(stored["result"]["result"], receipt["result"]);
}
