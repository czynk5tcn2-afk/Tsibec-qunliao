import { recoverApiTurn } from '../api-turn-recovery.mjs';
// Dependencies for extracted server functions. No server import, disk state or network.
import { createKeyedQueue } from "../next-core.mjs";
import vm from 'node:vm';
import fs from 'node:fs';
const source = fs.readFileSync(new URL('../server.mjs', import.meta.url), 'utf8');
import crypto from 'node:crypto';
import { effectiveEffort } from '../frontend-next/src/model-capabilities.mjs';
import { selectModel, modelIds } from '../frontend-next/src/model-catalog.mjs';
import { formatChatAttachments } from '../chat-attachments.mjs';
import { createPublicProgress, earlierPublicProgress } from '../public-progress.mjs';
export function serverContext(seed) {
  const context = vm.createContext({
    effectiveEffort, selectModel, modelIds, formatChatAttachments, createPublicProgress, earlierPublicProgress,
    beginConnectorDiagnostics: () => ({ args: [], finish: () => null }),
    crypto, URL, structuredClone, recoverApiTurn, withDocumentLease: createKeyedQueue(), withNotionPageLease: createKeyedQueue(), cliSelections: {}, storageFailure: null, refreshCliPaths() {},
    ...seed,
  });
  context.groupAgents ||= () => context.state?.agents || [];
  for (const name of ['attachNotionReceipts', 'recoverCliSession']) vm.runInContext(source.match(new RegExp(`^function ${name}\\([^]*?^}`, 'm'))[0], context);
  return context;
}
