import { defineEnvVars } from '@sveltejs/kit/env';

const optional = { schema: (value: string | undefined) => value };

export const variables = defineEnvVars({
  ADDRESS_HEADER: optional,
  CMS_ORIGIN: optional,
  CMS_PUBLIC_ORIGIN: optional,
  CONTENT_SOURCE: optional,
  DONATION_CHECKOUTS_JSON: optional,
  DONATIONS_MODE: optional,
  LIFECYCLE_DIRECT_CLIENTS: optional,
  LIFECYCLE_INTAKE_SECRET: optional,
  NODE_ENV: optional,
  TERRACE_LOCAL_PREVIEW: optional,
  TERRACE_LOCAL_PREVIEW_ORIGIN: optional
});
