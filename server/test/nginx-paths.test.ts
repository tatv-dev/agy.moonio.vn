import assert from 'node:assert/strict';
import test from 'node:test';
import { inspectNginxPaths } from '../src/system/nginx-paths.js';

const project = ['/srv/projects/my-app'];

test('matches the project root and nested output without requiring them to exist', () => {
  const report = inspectNginxPaths(`server {
  root /srv/projects/my-app;
  location / { root "/srv/projects/my-app/dist/client"; }
  location /assets/ {
    alias
      '/srv/projects/my-app/dist/assets/';
  }
}`, project);
  assert.deepEqual(report.roots, [project[0], `${project[0]}/dist/client`, `${project[0]}/dist/assets/`]);
  assert.deepEqual(report.matchedLines.map(line => line.line), [2, 3, 5]);
});

test('normalizes paths but does not match siblings, parents, comments or variable paths', () => {
  const report = inspectNginxPaths(`
# root /srv/projects/my-app/dist;
root /srv/projects/my-app-other/dist;
root /srv/projects;
root /srv/projects/my-app/../another-app;
root /srv/projects/my-app/$host;
set $note "root /srv/projects/my-app/dist;";
root /srv/projects/./my-app//dist/;
`, project);
  assert.deepEqual(report.matchedLines.map(line => line.line), [8]);
});
