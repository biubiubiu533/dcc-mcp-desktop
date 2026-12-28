import { listMagpieArtifacts } from '../../../api/artifactsClient';
import {
  listLibraryOutputs, listSessionSubagents, type OutputAssetRecord,
} from '../../../api/cuemeshNextClient';
import type { MagpieArtifactSummary } from '../../../types/artifacts';
import type { WorkbenchThread } from '../../../types/workbench';

export interface LibraryData {
  indexed: OutputAssetRecord[];
  spaces: MagpieArtifactSummary[];
  children: Map<string, { parent: string; agentId: string }>;
  fetchedAt: string;
  truncated: boolean;
}

export const emptyLibrary: LibraryData = {
  indexed: [], spaces: [], children: new Map(), fetchedAt: '', truncated: false,
};

// CueMesh has no global Library cursor. Only page the bounded, authorized Desktop projection.
export async function loadLibraryData(threads: WorkbenchThread[], current: () => boolean): Promise<LibraryData> {
  const [outputs, spaces] = await Promise.all([
    listLibraryOutputs({ limit: 300 }),
    listMagpieArtifacts({ limit: 200 }),
  ]);
  const sessions = new Set(threads.map((thread) => thread.cuemeshSessionId));
  const parents = new Set<string>();
  for (const item of outputs.items) {
    if (item.session_id && !sessions.has(item.session_id) && item.parent_session_id &&
        sessions.has(item.parent_session_id)) parents.add(item.parent_session_id);
  }
  // A registered output can supply its own parent ID. Require the actual child binding as well.
  const children: LibraryData['children'] = new Map();
  for (const parent of parents) {
    if (!current()) break;
    const result = await listSessionSubagents(parent, current);
    for (const child of result.children) {
      children.set(child.session_id, { parent, agentId: child.agent_id });
    }
  }
  return {
    indexed: outputs.items, spaces, children, fetchedAt: new Date().toISOString(),
    truncated: outputs.items.length >= 300 || spaces.length >= 200,
  };
}
