export type SshConnectionType = 'direct' | 'cloudflare';
export type SshAuthMethod = 'key' | 'password';

export type SshServer = {
  id: string;
  name: string;
  connectionType: SshConnectionType;
  host: string;
  port: number;
  cfHostname: string;
  sshUser: string;
  authMethod: SshAuthMethod;
  colorToken: string;
  tags: string[];
  description: string;
  hasPassword: boolean;
  hasPrivateKey: boolean;
  hasPassphrase: boolean;
  createdAt: number;
  updatedAt: number;
};

export type SshServerPayload = {
  name: string;
  connectionType: SshConnectionType;
  host: string;
  port: number;
  cfHostname: string;
  sshUser: string;
  authMethod: SshAuthMethod;
  colorToken: string;
  tags: string[];
  description: string;
  password?: string;
  privateKey?: string;
  passphrase?: string;
};

export type SftpEntry = {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
  mode: string;
  modTime: string;
};

export const SSH_COLOR_OPTIONS = [
  { id: 'c1', name: 'Blue' },
  { id: 'c2', name: 'Green' },
  { id: 'c3', name: 'Amber' },
  { id: 'c4', name: 'Red' },
  { id: 'c5', name: 'Purple' },
  { id: 'c6', name: 'Teal' },
  { id: 'c7', name: 'Orange' },
  { id: 'c8', name: 'Slate' },
] as const;
