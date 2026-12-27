//! Admission check for the workbench's in-process CueMesh adapter.
//! Its private DCC assistant counterpart has a separate scoped gateway.

use cuemesh_server::AppState;
use serde::Deserialize;
use std::{future::Future, pin::Pin, sync::Arc};
use uuid::Uuid;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Target {
    app: String,
    instance_id: Uuid,
    pid: u32,
}

type Check = Pin<Box<dyn Future<Output = Result<(), &'static str>> + Send>>;
pub(super) type Verifier = Arc<dyn Fn(Target) -> Check + Send + Sync>;

/// Retain only the adapter, never the account, database or conversation state.
pub(super) fn verifier(state: &AppState) -> Verifier {
    let adapter = Arc::clone(&state.dcc_mcp_adapter);
    Arc::new(move |target| {
        let adapter = Arc::clone(&adapter);
        Box::pin(async move {
            let app = target.app;
            let id = target.instance_id.to_string();
            let pid = target.pid;
            if pid == 0
                || app.is_empty()
                || app.len() > 64
                || !app
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            {
                return Err("dcc_target_invalid");
            }
            adapter
                .verify_local_instance(&app, &id, pid)
                .await
                .map_err(|_| "dcc_target_changed")?;
            // Run the linked adapter's own read-only diagnostics and fallback
            // contract. A successful scene read via a different route cannot
            // establish that this adapter can execute the first bound turn.
            let inspected = adapter.inspect_instance_for_pid(&app, &id, Some(pid)).await;
            adapter
                .verify_local_instance(&app, &id, pid)
                .await
                .map_err(|_| "dcc_target_changed")?;
            let receipt = inspected.map_err(|_| "dcc_live_unsupported")?;
            if receipt["app"] != app || receipt["gateway_session"] != id {
                return Err("dcc_target_unconfirmed");
            }
            Ok(())
        })
    })
}
