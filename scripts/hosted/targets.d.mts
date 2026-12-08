// Types for targets.mjs.

export type HostedName = 'preview' | 'production';
export const HOSTED_PROJECTS: Readonly<Record<HostedName, string>>;
export const SITE_URLS: Readonly<Record<HostedName, string>>;
export function loadHostedEnv(path?: string): void;
export interface HostedTarget {
  readonly name: HostedName;
  readonly url: string;
  readonly anonKey: string;
  readonly serviceKey: string | undefined;
  readonly siteUrl: string;
}
export function hostedTarget(
  name: string,
  options?: {
    needService?: boolean;
    env?: Record<string, string | undefined>;
  },
): HostedTarget;
