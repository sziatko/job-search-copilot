/// <reference types="vite/client" />

interface ImportMetaEnv {
  /** Set only in the Docker build (apps/web/Dockerfile); the dev server has none. */
  readonly VITE_APP_VERSION?: string;
}
