/// <reference types="vite/client" />

declare module 'monaco-editor/esm/vs/editor/editor.main.js' {
  export * from 'monaco-editor'
}

declare module 'monaco-editor/esm/vs/editor/edcore.main.js' {
  export * from 'monaco-editor'
}

// Per-icon ESM files reuse the packages' public component types.
declare module 'lucide-react/dist/esm/icons/*.mjs' {
  const Icon: import('lucide-react').LucideIcon
  export default Icon
}

declare module '@tabler/icons-react/dist/esm/icons/*.mjs' {
  const Icon: import('@tabler/icons-react').TablerIcon
  export default Icon
}

declare module '@icons-pack/react-simple-icons/icons/*.mjs' {
  const Icon: typeof import('@icons-pack/react-simple-icons').SiAnthropic
  export default Icon
  export const defaultColor: string
}
