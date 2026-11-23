import { parentPort, workerData } from 'node:worker_threads';
import { projectUsage, capacity } from './usage.mjs';
import { readQuality } from './quality.mjs';
import { sampleUsage } from './usage-history.mjs';

// Keep the usage parser cache warm. History has its own cross-process writer lock.
parentPort.on('message', () => {
  try {
    let totals;
    const observe = () => { totals = projectUsage(workerData.logDir, workerData.agents); return totals.agents; };
    const usageHistory = workerData.historyFile ? sampleUsage(workerData.historyFile, observe,
      [...new Set(Object.values(workerData.agents).map((a) => a.kind))]) : (observe(), null);
    parentPort.postMessage({ data: { usage: totals.tasks, agentUsage: usageHistory?.display || totals.agents, usageHistory,
      capacity: capacity(workerData.logDir, workerData.codexSessions, workerData.agents),
      quality: readQuality(workerData.qualityFile, workerData.qualitySubmittedFile), loading: false } });
  } catch { parentPort.postMessage({ error: true }); }
});
