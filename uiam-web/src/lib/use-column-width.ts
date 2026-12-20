import { useLayoutEffect, useRef, useState } from "react";

/**
 * 实测某一列的宽度（表格固定列偏移用）。
 *
 * 表格是 auto 布局：写死的列宽只会被浏览器当成「至少这么宽」，富余空间还会按比例
 * 摊分，操作列经常被撑成两三个按钮的宽度、业务列反被压窄。把操作列声明成 1px
 * （`w-px`）才能把它收敛到内容宽度；而右固定列要靠 `right` 偏移叠在它左边，
 * 这个偏移只能取实测值——本 hook 负责测。
 */
export function useColumnWidth<T extends HTMLElement = HTMLTableCellElement>() {
  const ref = useRef<T | null>(null);
  const [width, setWidth] = useState(0);

  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const sync = () => setWidth(Math.ceil(node.getBoundingClientRect().width));
    sync();
    const observer = new ResizeObserver(sync);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  return [ref, width] as const;
}
