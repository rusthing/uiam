import { defineConfig } from 'vitest/config'

/**
 * 单元测试配置。
 *
 * 只测 `src/**` 里的纯逻辑与元件（frontend-kit 同步过来的 `SpecTable`/列筛选/表单内核
 * 等自带测试，与其余各端共用同一份断言）。这里不引 vite.config：那份带模块联邦插件，
 * 跑测试不需要、也不该启动它。
 *
 * `@/` 别名与 `vite.config.ts`、`tsconfig.json` 保持一致。
 */
export default defineConfig({
  resolve: {
    alias: {
      '@': decodeURIComponent(new URL('./src', import.meta.url).pathname),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
  },
})
