/// <reference types="vite/client" />
interface ImportMetaEnv { readonly VITE_RELEASE_NUMBER?: string }
interface ImportMeta { readonly env: ImportMetaEnv }
