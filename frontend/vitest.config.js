import { defineConfig } from 'vitest/config';
import react from '@vitejs/plugin-react';

// Unit-test setup for the frontend (Phase 2.1): jsdom environment with the
// same React plugin the app builds with, so JSX in tests compiles identically.
// vite.config.js stays untouched (it carries the dev proxy); vitest picks this
// file up on its own.
export default defineConfig({
  plugins: [react()],
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.{js,jsx}'],
  },
});
