import { registerHooks } from 'node:module';

// Node runs the TypeScript as it is, but an ES import needs the file's
// extension: the shared modules import each other without one, as the
// Claude Code engine and opencode's Bun resolve them.
registerHooks({
  resolve(specifier, context, next) {
    try {
      return next(specifier, context);
    } catch (error) {
      if (!specifier.startsWith('.')) throw error;

      return next(`${specifier}.ts`, context);
    }
  },
});

await import('./statusline.ts');
