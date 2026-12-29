import { execSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { defineConfig, loadEnv, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'

function compareSemver(a: string, b: string): number {
  const pa = a.split('.').map((n) => Number(n) || 0)
  const pb = b.split('.').map((n) => Number(n) || 0)
  for (let i = 0; i < 3; i++) {
    if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  }
  return 0
}

function readAppVersion(): string {
  let pkgVer = '1.1.0'
  try {
    const pkg = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8')) as {
      version?: string
    }
    if (pkg.version) pkgVer = pkg.version.replace(/^v/i, '')
  } catch {
    // Keep default fallback
  }
  try {
    const tag = execSync('git describe --tags --abbrev=0', {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim()
      .replace(/^v/i, '')
    if (tag && /^\d+\.\d+\.\d+$/.test(tag) && compareSemver(tag, pkgVer) > 0) {
      return tag
    }
  } catch {
    // Fall back to package.json when git tags are unavailable
  }
  return pkgVer
}

function readGitSha(): string {
  try {
    return execSync('git rev-parse --short HEAD', { stdio: ['ignore', 'pipe', 'ignore'] })
      .toString()
      .trim()
  } catch {
    return ''
  }
}

function emitVersionManifest(version: string, commit: string): Plugin {
  return {
    name: 'emit-version-manifest',
    closeBundle() {
      const payload = {
        version,
        commit,
        builtAt: new Date().toISOString(),
      }
      writeFileSync(
        resolve(process.cwd(), 'dist', 'version.json'),
        JSON.stringify(payload, null, 2) + '\n',
        'utf8'
      )
    },
  }
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '')
  const routerTarget = env.VITE_OPENWRT_URL || 'http://192.168.1.1'
  const appVersion = readAppVersion()
  const gitSha = readGitSha()

  return {
    base: '/dashboard/',
    define: {
      __APP_VERSION__: JSON.stringify(appVersion),
      __GIT_SHA__: JSON.stringify(gitSha),
    },
    plugins: [react(), tailwindcss(), emitVersionManifest(appVersion, gitSha)],
    build: {
      outDir: 'dist',
      assetsDir: 'assets',
      sourcemap: false,
      minify: 'esbuild',
    },
    server: {
      port: 5173,
      proxy: {
        '/cgi-bin/dashboard-api': {
          target: routerTarget,
          changeOrigin: true,
          secure: false,
        },
        '/ubus': {
          target: routerTarget,
          changeOrigin: true,
          secure: false,
        },
      },
    },
  }
})
