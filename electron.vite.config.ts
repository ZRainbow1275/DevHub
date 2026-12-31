import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { resolve } from 'path'

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/main/bootstrap.ts'),
          workbench: resolve(__dirname, 'src/main/index.ts'),
          'resident-monitor': resolve(__dirname, 'src/main/residentMonitor.ts'),
          'watchdog-process/main': resolve(__dirname, 'src/watchdog-process/main.ts'),
          // source: 0602/03-spec §5.2 / §6 — ConsoleBridge utility process entry (mirrors watchdog).
          'console-bridge-process/main': resolve(__dirname, 'src/console-bridge-process/main.ts')
        },
        output: { chunkFileNames: '[name]-[hash].js' }
      }
    },
    resolve: {
      alias: {
        '@main': resolve(__dirname, 'src/main'),
        '@shared': resolve(__dirname, 'src/shared')
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin({ exclude: ['zod'] })],
    build: {
      lib: {
        entry: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          monitor: resolve(__dirname, 'src/preload/monitor.ts'),
          'monitor-popout': resolve(__dirname, 'src/preload/monitor-popout.ts')
        },
        formats: ['cjs'],
        fileName: (_format, entryName) => `${entryName}.cjs`
      },
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          monitor: resolve(__dirname, 'src/preload/monitor.ts'),
          'monitor-popout': resolve(__dirname, 'src/preload/monitor-popout.ts')
        },
        output: {
          entryFileNames: '[name].cjs'
        }
      }
    },
    resolve: {
      alias: {
        '@shared': resolve(__dirname, 'src/shared')
      }
    }
  },
  renderer: {
    plugins: [react()],
    server: {
      host: '127.0.0.1',
      fs: {
        allow: [resolve(__dirname, '..')]
      }
    },
    resolve: {
      alias: {
        '@renderer': resolve(__dirname, 'src/renderer'),
        '@shared': resolve(__dirname, 'src/shared')
      }
    },
    root: resolve(__dirname, 'src/renderer'),
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          monitor: resolve(__dirname, 'src/renderer/monitor.html'),
          'monitor-popout': resolve(__dirname, 'src/renderer/monitor-popout.html')
        }
      }
    }
  }
})
