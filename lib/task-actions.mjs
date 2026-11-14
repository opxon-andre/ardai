// Bulk actions are deliberately narrower than starting individual tasks.
export function canBulkAction(task, action) {
  if (!task || task.archivedAt) return false;
  if (action === 'archive') return ['done', 'stopped', 'failed'].includes(task.status);
  if (action === 'stop') return ['running', 'ready', 'interrupted', 'needs-human', 'blocked'].includes(task.status);
  if (action === 'clean') return task.status !== 'done';
  if (action === 'retry') return ['stopped', 'failed', 'needs-human', 'interrupted'].includes(task.status)
    && Boolean(task.lastAgent || task.assignedAgent || task.startedAt || task.attempts > 0 || Object.keys(task.sessions || {}).length);
  return false;
}
