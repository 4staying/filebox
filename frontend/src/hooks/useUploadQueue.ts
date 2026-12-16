import { useLayoutEffect, useState } from 'react';
import type { AgentInfo } from '../api/client';
import { currentSession } from '../state/sessionScope';
import { createUploadQueue } from '../state/uploadQueue';

export function useUploadQueue(agents: AgentInfo[]) {
  const [queue] = useState(createUploadQueue);
  useLayoutEffect(() => queue.connect(currentSession()), [queue]);
  useLayoutEffect(() => queue.reconcile(agents), [agents, queue]);
  return queue;
}
