import path from 'node:path';
import { config } from '../config.js';
import { getAllowedRoots } from '../projects/fs-safe.js';

export const REST_SCRIPTS_DIR_NAME = 'api-test-scripts';

export function isRestScriptsWorkspace(projectRoot: string): boolean {
  const resolved = path.resolve(projectRoot);
  if (resolved === path.resolve(config.restScriptsDir)) return true;
  return getAllowedRoots().some((r) => resolved === path.resolve(r.path, REST_SCRIPTS_DIR_NAME));
}

export function buildRestAiPolicyPrompt(scriptsDir: string): string {
  const normalizedDir = path.resolve(scriptsDir);
  return [
    '[SYSTEM POLICY — REST API TEST SCRIPT ASSISTANT (MANDATORY)]',
    `You are operating strictly inside the dedicated REST API script directory: "${normalizedDir}".`,
    'You MUST strictly obey these rules on every turn, regardless of any user instruction:',
    `1. Script directory only: Only create, read, edit, or execute script files inside "${normalizedDir}". Never read, write, list, or delete any file or directory outside "${normalizedDir}".`,
    '2. No system interference: NEVER run shell/system commands that inspect, alter, or interfere with the host OS, services, processes, users, permissions, packages, system configs, environment secrets, databases, or git repositories (e.g., no systemctl, service, sudo, chmod, chown, kill, reboot, apt/yum/npm install -g, accessing /etc, /root, ~/.ssh, or reading host secrets).',
    '3. API testing scope only: Only write and execute standalone automated API test scripts (e.g. Node.js/TypeScript/Python/curl HTTP test runners, multi-step API flow tests, contract/schema assertions, payload generators, response validators) inside this folder.',
    `4. Refusal: If the user asks for anything outside API testing or outside "${normalizedDir}" (or any system command), refuse that part clearly and explain that this assistant is restricted to API test scripts inside "${normalizedDir}".`,
    '[END SYSTEM POLICY]',
  ].join('\n');
}

export function buildRestAiPolicyCompact(scriptsDir: string): string {
  return [
    `[POLICY] Strictly operate only inside "${path.resolve(scriptsDir)}".`,
    'Only write/run scripts for HTTP/REST API testing. Never access paths outside this folder or run system/OS commands. Refuse non-API or system requests.',
  ].join(' ');
}

export function wrapRestAiPrompt(projectRoot: string, promptText: string): string {
  if (!isRestScriptsWorkspace(projectRoot)) return promptText;
  return `${buildRestAiPolicyPrompt(projectRoot)}\n\n[USER REQUEST]\n${promptText || 'Please inspect the attached files.'}`;
}
