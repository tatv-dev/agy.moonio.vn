export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'HEAD' | 'OPTIONS';

export type KeyValueItem = {
  key: string;
  value: string;
  enabled: boolean;
};

export type RestAuthConfig =
  | { type: 'none' }
  | { type: 'bearer'; token: string }
  | { type: 'basic'; username: string; password: string }
  | { type: 'apikey'; key: string; value: string; addTo: 'header' | 'query' };

export type RestBodyType = 'none' | 'json' | 'raw' | 'urlencoded';

export type RestCollection = {
  id: string;
  parentId?: string | null;
  name: string;
  colorToken: string;
  createdAt: number;
  updatedAt: number;
};

export type RestEnvironment = {
  id: string;
  name: string;
  variables: KeyValueItem[];
  createdAt: number;
  updatedAt: number;
};

export type RestRequest = {
  id: string;
  collectionId: string | null;
  name: string;
  method: HttpMethod;
  url: string;
  params: KeyValueItem[];
  headers: KeyValueItem[];
  auth: RestAuthConfig;
  bodyType: RestBodyType;
  bodyContent: string;
  createdAt: number;
  updatedAt: number;
};

export type RestHistoryItem = {
  id: string;
  method: HttpMethod;
  url: string;
  status: number | null;
  durationMs: number;
  sizeBytes: number;
  request: {
    method: HttpMethod;
    url: string;
    params: KeyValueItem[];
    headers: KeyValueItem[];
    auth: RestAuthConfig;
    bodyType: RestBodyType;
    bodyContent: string;
  };
  createdAt: number;
};

export type RestResponse = {
  status: number;
  statusText: string;
  durationMs: number;
  sizeBytes: number;
  truncated?: boolean;
  contentType: string;
  headers: [string, string][];
  body: string;
  isJson: boolean;
  historyItem?: RestHistoryItem;
};

export type RestOpenTab = {
  tabId: string;
  savedId: string | null;
  collectionId: string | null;
  name: string;
  method: HttpMethod;
  url: string;
  params: KeyValueItem[];
  headers: KeyValueItem[];
  auth: RestAuthConfig;
  bodyType: RestBodyType;
  bodyContent: string;
  dirty: boolean;
  sending: boolean;
  error: string;
  response: RestResponse | null;
};

export const HTTP_METHODS: HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];
