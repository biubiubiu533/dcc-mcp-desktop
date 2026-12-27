//! Admission check for the workbench's in-process CueMesh adapter.
//! Its private DCC assistant counterpart has a separate scoped gateway.

use cuemesh_server::AppState;
use serde::Deserialize;
use serde_json::{json, Value};
use std::{future::Future, net::IpAddr, pin::Pin, sync::Arc};
use uuid::Uuid;

const CHANGED: &str = "dcc_target_changed";
const UNSUPPORTED: &str = "dcc_live_unsupported";

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(crate) struct Target {
    app: String,
    instance_id: Uuid,
    pid: u32,
}

type Check = Pin<Box<dyn Future<Output = Result<(), &'static str>> + Send>>;
pub(super) type Verifier = Arc<dyn Fn(Target) -> Check + Send + Sync>;

fn revoked(value: &Value) -> bool {
    value["stale"] == true
        || value["revoked"] == true
        || matches!(value["status"].as_str(), Some("stale" | "revoked"))
}

impl Target {
    // live_instances filters out stale and unavailable registrations. Bind the
    // exact route and launch as well, including changes that reuse a host PID.
    fn registration(&self, rows: Vec<Value>, id: &str) -> Result<Value, &'static str> {
        let short = &id[..8];
        let mut candidates = rows.into_iter().filter(|row| {
            row["instance_id"] == id
                || (row["dcc_type"] == self.app && row["instance_short"] == short)
        });
        let row = candidates.next().ok_or(CHANGED)?;
        let host = row["host"].as_str().ok_or(CHANGED)?;
        // The service PID may belong to a sidecar. Only use it for legacy
        // registrations without either of Core's host PID fields.
        let host_pids = [&row["host_pid"], &row["lifecycle"]["host_pid"]];
        let pid_matches = if host_pids.iter().all(|v| v.is_null()) {
            row["pid"] == self.pid
        } else {
            host_pids.into_iter().all(|v| v.is_null() || v == self.pid)
        };
        if candidates.next().is_some()
            || row["instance_id"] != id
            || row["dcc_type"] != self.app
            || row["instance_short"] != short
            || (host != "localhost" && !host.parse::<IpAddr>().is_ok_and(|ip| ip.is_loopback()))
            || !pid_matches
            || (!row["lifecycle"]["dcc_pid"].is_null() && row["lifecycle"]["dcc_pid"] != self.pid)
            || revoked(&row)
            || revoked(&row["instance_status"])
            || revoked(&row["lifecycle"])
        {
            return Err(CHANGED);
        }
        Ok(row)
    }

    fn confirm(&self, reply: &Value, bound: &Value) -> Result<(), &'static str> {
        let meta = &reply["_meta"]["dcc"];
        if meta["instance_id"] != bound["instance_id"] {
            return Err(UNSUPPORTED);
        }
        // Core injects the UUID and app but may omit host_pid. Diagnostics
        // can also report the host directly or inside the REST output.
        for value in [meta, reply, &reply["output"]] {
            let conflict = ["dcc_type", "instance_id", "instance_short", "launch_id"]
                .into_iter()
                .any(|field| {
                    !bound[field].is_null() && value.get(field).is_some_and(|v| v != &bound[field])
                });
            if conflict
                || revoked(value)
                || value.get("host_pid").is_some_and(|v| v != self.pid)
                || (!value["dcc_name"].is_null() && value["dcc_name"] != self.app)
                || (!value["instance_uuid"].is_null()
                    && value["instance_uuid"] != bound["instance_id"])
                || (!value["dcc_pid"].is_null() && value["dcc_pid"] != self.pid)
            {
                return Err("dcc_target_unconfirmed");
            }
        }
        Ok(())
    }
}

fn same_registration(bound: &Value, current: &Value) -> bool {
    [
        "/host",
        "/port",
        "/pid",
        "/host_pid",
        "/lifecycle/host_pid",
        "/launch_id",
        "/started_at",
        "/mcp_url",
        "/discovery_mcp_url",
    ]
    .into_iter()
    .all(|path| bound.pointer(path) == current.pointer(path))
}

/// Retain only the adapter, never the account, database or conversation state.
pub(super) fn verifier(state: &AppState) -> Verifier {
    let adapter = Arc::clone(&state.dcc_mcp_adapter);
    Arc::new(move |target| {
        let adapter = Arc::clone(&adapter);
        Box::pin(async move {
            let app = target.app.as_str();
            let id = target.instance_id.to_string();
            if target.pid == 0
                || target.instance_id.is_nil()
                || app.is_empty()
                || app.len() > 64
                || !app
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
            {
                return Err("dcc_target_invalid");
            }
            let resolve = || async {
                // Keep CueMesh's own local admission policy. Its check returns
                // no registration, so revalidate the snapshot used for routing.
                adapter
                    .verify_local_instance(app, &id, target.pid)
                    .await
                    .map_err(|_| CHANGED)?;
                target.registration(adapter.live_instances().await.map_err(|_| CHANGED)?, &id)
            };
            let bound = resolve().await?;
            let probe = async |action: &str| {
                // A qualified slug goes straight to /v1/call on this adapter.
                // inspect_instance_for_pid projects away the raw host identity.
                let slug = format!("{app}.{}.{action}", &id[..8]);
                let result = adapter
                    .call_discovered_capability(Some(app), &slug, &json!({}))
                    .await;
                if !same_registration(&bound, &resolve().await?) {
                    return Err(CHANGED);
                }
                let reply = result.map_err(|_| UNSUPPORTED)?;
                target.confirm(&reply, &bound)?;
                Ok(reply)
            };
            let mut reply = probe("dcc_diagnostics__get_instance_info").await?;
            // Match the linked adapter's read-only fallbacks only for a
            // confirmed receipt. A transport-level unknown-slug cannot dial.
            let fallback = match (app, reply["error"].as_str()) {
                ("maya", Some("unknown-action" | "no-source-file")) => {
                    Some("maya_scene__get_session_info")
                }
                ("blender", Some("unknown-action" | "no-source-file")) => {
                    Some("blender_scene__get_session_info")
                }
                ("3dsmax", Some("unknown-action")) => Some("3dsmax_scene__get_scene_info"),
                _ => None,
            };
            if let Some(action) = fallback {
                reply = probe(action).await?;
            }
            if reply["success"] == false
                || reply["isError"] == true
                || reply["output"]["success"] == false
                || !reply["error"].is_null()
            {
                return Err(UNSUPPORTED);
            }
            Ok(())
        })
    })
}
