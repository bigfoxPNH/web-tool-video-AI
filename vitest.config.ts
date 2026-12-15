import { defineConfig } from 'vitest/config';

// Unit tests target the framework-agnostic pure layers (domain + queue engine + render port).
// Browser-only APIs (IndexedDB, MediaRecorder, HTMLVideoElement) are tested via fallbacks/mocks.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'lcov'],
      include: [
        'src/domain/**/*.ts',
        'src/services/batchQueueEngine.ts',
        'src/adapters/videoRenderAdapter.ts',
        'src/adapters/scriptGeneratorAdapter.ts',
      ],
      thresholds: {
        lines: 80,
        functions: 80,
        branches: 70,
        statements: 80,
      },
    },
  },
});
