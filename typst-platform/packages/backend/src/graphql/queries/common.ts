/** How the project queries have always worded a refusal, and how a list of them is written. */
import type { Policy } from '../operation.js';
import { projectOf } from '../targets.js';

export const problem = (message: string) => ({ data: null, errors: [{ message }] });

/** A project query that lists the project, in the words it has always refused in. */
export const listed: Policy = {
  scope: 'project',
  grant: 'read',
  target: projectOf,
  missing: () => ({
    data: { project: null },
    errors: [{ message: "The project was deleted or you don't have access to it anymore.", code: 'PROJECT_NOT_FOUND', issues: ['PROJECT_NOT_FOUND'] }],
  }),
  refused: () => ({
    data: { project: null },
    errors: [{ message: "You don't have access to this project.", code: 'ACCESS_DENIED', issues: ['PROJECT_NOT_FOUND'] }],
  }),
};

/** A project query that refreshes part of one. */
export const refreshed: Policy = {
  scope: 'project',
  grant: 'read',
  target: projectOf,
  missing: () => ({ data: { project: null } }),
  refused: () => ({ data: { project: null }, errors: [{ message: "You don't have access to this project.", code: 'ACCESS_DENIED' }] }),
};

/** The fields of a project that are its share links. */
export const SHARE_LINKS = ['shareLinkReadOnly', 'shareLinkReviewOnly', 'shareLinkReadWrite'];
