# DCC Buddy personal sidebar

## Targeted client action

The [versioned client catalog](../src/lib/interfaceActionCatalog.ts) registers `manage_sidebar` for the active desktop client. Its implementation uses [manageSidebar.ts](../src/api/manageSidebar.ts). The client requires an authenticated request addressed to this window and session. On a [bound connection](assistant-collaboration-library.md#connection-and-tool-discovery), call `control_desktop_ui` with `{"action":"manage_sidebar","operation":"list"}`. Older services lack a targeted action stream. Desktop publishes the operation schema with `currentlyAvailable: false` and omits it from `supportedActions` on those connections.

| Export | Use |
| --- | --- |
| `MANAGE_SIDEBAR_INPUT_SCHEMA` | Closed JSON Schema for action parameters. Preserve the nested constraints and operation-specific fields. |
| `ManageSidebarParams`, `SidebarManifest`, `SidebarReceipt` | TypeScript request, manifest and response contracts. |
| `SIDEBAR_OPERATIONS` | Advertise these eight operations through the client capability catalog. |
| `isSidebarAvailable()` | Requires a mounted workspace, a live roster from the current connection, a resolved account and readable profile storage. Report unavailable when false. |
| `manage_sidebar(params)` | Synchronous dispatcher. Pass the action parameters once and return its structured receipt. |

The bridge must authenticate the caller and enforce the target client, session and connection revision before dispatch. Expose read access for list, validate and preview. The five mutations require permission to request a local sidebar change. If the catalog supports only one permission for the action, use the stronger requirement. Do not register the panel adapter, a decision action, or an approval parameter. Never forward profile identifiers, filesystem paths, credentials or grants as input.

## Request format

Use `scope` with every operation except `list`. It defaults to `profile`. A request for `project` applies only to the current non-draft conversation's bound project. A missing binding returns `project_unavailable`.

| Operation | Additional fields | Effect |
| --- | --- | --- |
| `list` | None | Read the current profile and current project together, including disabled entries. |
| `validate` | `manifest` | Check the version, fields, data sources and required permissions. |
| `preview` | `manifest` | Plan an installation and return the proposed projection separately from the current one. |
| `install` | `manifest` | Request installation. Replace a disabled or incompatible entry by reusing its ID. |
| `reorder` | `id`, `order` | Set the integer order within personal tabs. |
| `disable` | `id` | Keep the manifest and drop all active grants, badges and registrations. |
| `remove` | `id` | Remove the scoped entry and stop its triggers. |
| `rollback` | None | Review and undo the last change to one tab in this scope. A successful undo consumes the backup. |

A review tab can be previewed with this request.

```json
{
  "operation": "preview",
  "scope": "project",
  "manifest": {
    "version": 1,
    "id": "personal.review",
    "title": "Review",
    "view": "review",
    "placement": { "modes": ["muse", "studio", "grok-bots"], "order": 10 },
    "dataSources": ["approvals", "runs"],
    "triggers": ["approval_requested", "run_finished"]
  }
}
```

Change the operation to `install` to request the same tab. The expanded sidebar shows the action, title, stable ID, affected scope, placement, data and event permissions. Every mutation, including rollback, requires a local decision within two minutes. A second request cannot replace a pending review. A change of profile, project or connection invalidates the proposal. Changed storage also invalidates it.

## Verification

- `ok: false` with `code: "approval_required"` means that nothing was written yet. Ask the user to review the expanded sidebar, then call `{"operation":"list"}` on the same client. Do not automatically retry a mutation.
- `sidebar.pending` identifies an outstanding review. `sidebar.lastDecision` identifies the most recent local decision in this binding. Check its operation, ID, scope and code. An applied decision follows a fresh read of the written document and the other active scope. Verify the resulting state even after a client restart, when the in-memory decision is absent.
- `sidebar.tabs` includes disabled entries and reasons. `sidebar.effective` contains enabled personal tabs for the current mode. `sidebar.order` starts with the mode's built-in destinations, followed by personal IDs in ascending order, breaking ties by ID. `sidebar.registrations` lists actual active badge subscriptions. It excludes unread counts and session contents.
- `sidebar.renderedIds` lists personal tab buttons observed after the latest React commit. It is null when the expanded panel is unmounted. Compare it to the effective IDs for a mounted-panel check. A collapsed or temporarily hidden sidebar can have registrations without mounted tab buttons.
- `sidebar.rollback` names the undoable tab for each available scope. Incompatible, invalid or under-granted manifests are inactive and cannot register events. Remove them, restore a compatible backup, or install a compatible manifest with fresh approval. Unknown storage formats remain untouched.

## Safety and lifecycle

For a native in-process service, Desktop checks ownership of the exact local
listener and uses its verified service home plus the account as the stable
identity. A new port after a restart therefore keeps the same personal tabs.
An explicit connection stays bound to the selected origin and account, even
when it uses the same port as the native service.

The runtime stores a bounded version 1 document in the user's WebView storage for each verified CueMesh endpoint and account, personal home and optional project. The key is independent of the app version and the shipped layout. There are at most 16 tabs per scope and a single prior entry in the same write. A personal ID cannot replace a built-in destination. Active tabs in different scopes cannot share an ID in the same effective sidebar.

Review views require `approvals`. Activity views require `runs`. With both sources, the view determines which group appears first. A user can open the associated conversation or navigate to its existing approval control. The tab cannot approve a request. The only automation is a local unread badge. The workbench supplies new approval requests in the granted scope and verified completion or failure events for the active chat run. Cancelling a run or leaving a chat does not generate a completion badge. Triggers cannot run code, read files, load URLs or issue commands. Startup skips existing events. Opening a tab clears its count. Use Up, Down, Home and End to switch tabs and Escape to collapse the view. Leaving the mode, disconnecting, switching scope, disabling or removing a tab drops inactive registrations.

The UI uses existing workbench tokens and the pinned Artwork inputs in [artwork.lock.json](artwork.lock.json), including the Studio 0.2.0-rc.1 system and UI guidance at revision `29a830a3b32e3745afbcadd706adbb9e85d6ba18`. No new assets are fetched.
