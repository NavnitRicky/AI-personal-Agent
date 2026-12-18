// Local tasks (Phase 4) — per-account atomic JSON:
// backend/data/users/<id>/tasks.json. Works fully without Google.
const crypto = require('crypto');
const { readJson, writeJson, storeError, cleanText } = require('./localStore');
const activity = require('./activityLog');

const FILE = 'tasks.json';
const MAX_TASKS = 2000;
const PRIORITIES = ['low', 'medium', 'high', 'urgent'];
const STATUSES = ['todo', 'in_progress', 'done'];
const PRIORITY_RANK = { urgent: 0, high: 1, medium: 2, low: 3 };

function readTasks(userId) {
  const data = readJson(userId, FILE, { tasks: [] });
  return Array.isArray(data.tasks) ? data.tasks : [];
}
function writeTasks(userId, tasks) {
  writeJson(userId, FILE, { tasks });
}

function normalizeInput(input, existing = null) {
  const title = cleanText(input.title ?? existing?.title, 300, 'Title');
  if (!title) throw storeError('A task needs a title.');
  const description = cleanText(input.description ?? existing?.description ?? '', 5000, 'Description');
  const category = cleanText(input.category ?? existing?.category ?? 'General', 60, 'Category') || 'General';
  const priority = input.priority ?? existing?.priority ?? 'medium';
  if (!PRIORITIES.includes(priority)) throw storeError(`Priority must be one of: ${PRIORITIES.join(', ')}.`);
  let status = input.status ?? existing?.status ?? 'todo';
  if (!STATUSES.includes(status)) throw storeError(`Status must be one of: ${STATUSES.join(', ')}.`);
  let progress = input.progress ?? existing?.progress ?? (status === 'done' ? 100 : 0);
  progress = Math.min(Math.max(parseInt(progress, 10) || 0, 0), 100);
  if (status === 'done') progress = 100;
  if (progress === 100 && status !== 'done' && input.progress !== undefined) status = 'done';
  if (status !== 'done' && progress === 100) progress = 90;
  let deadline = null;
  const rawDeadline = input.deadline !== undefined ? input.deadline : existing?.deadline;
  if (rawDeadline) {
    const d = new Date(rawDeadline);
    if (Number.isNaN(d.getTime())) throw storeError('The deadline is not a valid date.');
    deadline = d.toISOString();
  }
  return { title, description, category, priority, status, progress, deadline };
}

function publicTask(t, now = new Date()) {
  return {
    ...t,
    overdue: t.status !== 'done' && Boolean(t.deadline) && new Date(t.deadline) < now,
  };
}

function listTasks(userId, { status = '', category = '', priority = '', search = '', overdueOnly = false, sort = 'deadline', limit = 500 } = {}) {
  const now = new Date();
  const q = String(search || '').toLowerCase();
  const tasks = readTasks(userId)
    .map((t) => publicTask(t, now))
    .filter((t) => !status || t.status === status)
    .filter((t) => !category || t.category.toLowerCase() === String(category).toLowerCase())
    .filter((t) => !priority || t.priority === priority)
    .filter((t) => !overdueOnly || t.overdue)
    .filter((t) => !q || `${t.title} ${t.description} ${t.category}`.toLowerCase().includes(q));
  const byDeadline = (a, b) => {
    if (!a.deadline && !b.deadline) return 0;
    if (!a.deadline) return 1;
    if (!b.deadline) return -1;
    return new Date(a.deadline) - new Date(b.deadline);
  };
  const sorters = {
    deadline: (a, b) => (a.status === 'done') - (b.status === 'done') || byDeadline(a, b) || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority],
    priority: (a, b) => (a.status === 'done') - (b.status === 'done') || PRIORITY_RANK[a.priority] - PRIORITY_RANK[b.priority] || byDeadline(a, b),
    created: (a, b) => new Date(b.createdAt) - new Date(a.createdAt),
    title: (a, b) => a.title.localeCompare(b.title),
  };
  tasks.sort(sorters[sort] || sorters.deadline);
  return tasks.slice(0, Math.min(Math.max(parseInt(limit, 10) || 500, 1), MAX_TASKS));
}

function categories(userId) {
  return [...new Set(readTasks(userId).map((t) => t.category))].sort();
}

function getTask(userId, id) {
  const t = readTasks(userId).find((x) => x.id === id);
  if (!t) throw storeError('That task could not be found.', 404);
  return publicTask(t);
}

function createTask(userId, input = {}, { source = 'app' } = {}) {
  const tasks = readTasks(userId);
  if (tasks.length >= MAX_TASKS) throw storeError(`You have ${MAX_TASKS} tasks — delete some before adding more.`);
  const now = new Date().toISOString();
  const normalized = normalizeInput(input);
  const task = {
    id: crypto.randomUUID(),
    ...normalized,
    createdAt: now,
    updatedAt: now,
    completedAt: normalized.status === 'done' ? now : null,
  };
  tasks.push(task);
  writeTasks(userId, tasks);
  activity.record(userId, { action: 'task_created', details: `"${task.title}" (${task.priority}, ${task.category})`, source });
  return publicTask(task);
}

function updateTask(userId, id, input = {}, { source = 'app' } = {}) {
  const tasks = readTasks(userId);
  const index = tasks.findIndex((t) => t.id === id);
  if (index < 0) throw storeError('That task could not be found.', 404);
  const existing = tasks[index];
  const normalized = normalizeInput(input, existing);
  const justCompleted = normalized.status === 'done' && existing.status !== 'done';
  tasks[index] = {
    ...existing,
    ...normalized,
    updatedAt: new Date().toISOString(),
    completedAt: normalized.status === 'done' ? (existing.completedAt || new Date().toISOString()) : null,
  };
  writeTasks(userId, tasks);
  if (justCompleted) {
    activity.record(userId, { action: 'task_completed', details: `"${tasks[index].title}" completed`, source });
  }
  return publicTask(tasks[index]);
}

function deleteTask(userId, id) {
  const tasks = readTasks(userId);
  const next = tasks.filter((t) => t.id !== id);
  if (next.length === tasks.length) throw storeError('That task could not be found.', 404);
  writeTasks(userId, next);
  return { deleted: true, id };
}

module.exports = {
  listTasks, getTask, createTask, updateTask, deleteTask, categories,
  PRIORITIES, STATUSES,
};
