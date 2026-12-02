// Public surface of the database feature (see CONTRACT.md §Component contracts).
export { DatabaseView } from './DatabaseView';
export { RowProperties } from './RowProperties';
export { createDatabaseFromTemplate, getTodayTasks, getUpcoming, createRow, setCell } from './model';
export { ValueView } from './cells';
export { DATABASE_TEMPLATES } from '@monolith/shared';
export type { DatabaseTemplateId, TaskItem } from '@monolith/shared';
