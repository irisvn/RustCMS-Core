import type { DefaultTheme } from 'vitepress'

export const sidebar: DefaultTheme.SidebarItem[] = [
  {
    text: "First",
    items: [
      { text: "Page A", link: '/a/page' },
      { link: "/b", text: 'Page B' },
      { text: "Nested", items: [{ text: "Page C", link: '/c' }] },
    ],
  },
]
