import type { ClientSurfaceActionEvent } from '../../../api/surfaceBridgeClient';
import { runCollaborationAction } from '../collaboration/actions';
import { runLibraryAction } from '../library/actions';
import { isAssistantAction, parseRequest, readFailure } from '../../../lib/assistantActions';
import { bindDesktopRead } from './scope';

export { ASSISTANT_ACTIONS, isAssistantAction, type AssistantAction, type AssistantActionParams } from '../../../lib/assistantActions';
export { navigateCollaborationInbox } from '../collaboration/actions';

/** The dispatcher owns request correlation and result delivery. No rows enter the global client snapshot. */
export async function handleAssistantAction(event: ClientSurfaceActionEvent, connected = () => true) {
  if (!isAssistantAction(event.action)) return null;
  try {
    const request = parseRequest(event.action, event.params);
    if (!request) return { status: 'invalid_params' } as const;
    const bound = await bindDesktopRead(event, connected);
    if (bound.status !== 'ok') return { status: bound.status };
    if (request.action === 'query_library' || request.action === 'open_library_item') {
      return await runLibraryAction(request, bound.scope);
    }
    return await runCollaborationAction(request, bound.scope);
  } catch (error) {
    const failure = readFailure(error);
    return failure.status === 'missing_file' ? { status: 'unavailable' } as const : failure;
  }
}

export type AssistantActionResult = NonNullable<Awaited<ReturnType<typeof handleAssistantAction>>>;
