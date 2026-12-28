/// <reference types="vite/client" />

// One Tabler icon per file (src/components/icons/tabler.ts): the package types only its index.
declare module "@tabler/icons-react/dist/esm/icons/*.mjs" {
  const icon: import("@tabler/icons-react").Icon;
  export default icon;
}
