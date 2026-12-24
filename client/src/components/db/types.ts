export type DbEngine = 'mysql' | 'postgres' | 'mongodb';
export type DbConnectionType = 'direct' | 'cloudflare' | 'ssh_tunnel';

export type DbConnection = {
  id: string;
  name: string;
  engine: DbEngine;
  connectionType: DbConnectionType;
  host: string;
  port: number;
  cfHostname: string;
  sshServerId: string | null;
  dbUser: string;
  defaultDatabase: string;
  useSsl: boolean;
  colorToken: string;
  tags: string[];
  description: string;
  hasPassword: boolean;
  createdAt: number;
  updatedAt: number;
};

export type DbConnectionPayload = {
  name: string;
  engine: DbEngine;
  connectionType: DbConnectionType;
  host: string;
  port: number;
  cfHostname: string;
  sshServerId: string | null;
  dbUser: string;
  password?: string;
  defaultDatabase: string;
  useSsl: boolean;
  colorToken: string;
  tags: string[];
  description: string;
};

export type DbTableInfo = {
  name: string;
  type: 'table' | 'view';
  rows: number | null;
  engine?: string;
  sizeBytes?: number | null;
};

export type DbColumnInfo = {
  name: string;
  type: string;
  nullable: boolean;
  key: string;
  defaultValue: string | null;
  extra: string;
  comment: string;
};

export type DbIndexInfo = {
  name: string;
  columns: string[];
  unique: boolean;
  type: string;
};

export type DbDataResult = {
  columns: string[];
  primaryKeys: string[];
  rows: Record<string, unknown>[];
  total: number;
  page: number;
  pageSize: number;
};

export type DbQueryResult = {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  affectedRows: number | null;
  durationMs: number;
  message?: string;
};

export const DB_COLOR_OPTIONS = [
  { id: 'c1', name: 'Blue' },
  { id: 'c2', name: 'Green' },
  { id: 'c3', name: 'Amber' },
  { id: 'c4', name: 'Red' },
  { id: 'c5', name: 'Purple' },
  { id: 'c6', name: 'Teal' },
  { id: 'c7', name: 'Orange' },
  { id: 'c8', name: 'Slate' },
] as const;
