// GitHub integration. Eager-safe exports only (tiny): the view itself is `GitHubView` (lazy-load './GitHubView').
export { goGh } from './nav';
export { parseGitHubUrl, webUrl } from './route';
export { useGhAuth, initGitHubAuth } from './auth';
export { useGitHubSearch } from './search';
