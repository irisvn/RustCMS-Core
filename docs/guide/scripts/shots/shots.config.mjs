// What scripts/shots/shots.mjs captures. `id` is the image path under
// docs/guide/src/public/img (without .webp); `path` is relative to the site's
// admin URL; `element` crops to a selector; `mask` hides other personal data
// (the signed-in account is always renamed Demo User / demo@example.com).
// Local only: `account` signs in as another of the site's accounts, `after`
// runs once the image is saved (to undo what `actions` changed).
export const SITES = {
  rblog: {
    name: 'RBlog',
    url: 'https://cms.ducdoblog.com/admin',
    emailEnv: 'RBLOG_EMAIL',
    passwordEnv: 'RBLOG_PASSWORD',
  },
  rdp: {
    name: 'RDockPanel',
    url: 'https://rdockpanel.ducdoblog.com/admin',
    emailEnv: 'RDP_EMAIL',
    passwordEnv: 'RDP_PASSWORD',
  },
  // examples/lms run like admin-ui/e2e/serve.sh (port 8124) with its seeders; writes allowed.
  lms: {
    name: 'examples/lms',
    url: process.env.LMS_ADMIN ?? 'http://localhost:8124/admin',
    emailEnv: 'LMS_EMAIL',
    passwordEnv: 'LMS_PASSWORD',
    accounts: {
      staff: { emailEnv: 'LMS_STAFF_EMAIL', passwordEnv: 'LMS_PASSWORD' },
      teacher: { emailEnv: 'LMS_TEACHER_EMAIL', passwordEnv: 'LMS_PASSWORD' },
      editor: { emailEnv: 'LMS_EDITOR_EMAIL', passwordEnv: 'LMS_PASSWORD' },
    },
    writable: true,
  },
  // `just e2e`'s server or `cargo run -p demo -- serve` with its seeders; writes allowed.
  local: {
    name: 'examples/demo',
    url: process.env.LOCAL_ADMIN ?? 'http://localhost:8123/admin',
    emailEnv: 'LOCAL_EMAIL',
    passwordEnv: 'LOCAL_PASSWORD',
    accounts: { editor: { emailEnv: 'LOCAL_EDITOR_EMAIL', passwordEnv: 'LOCAL_EDITOR_PASSWORD' } },
    writable: true,
  },
}

export const SHOTS = [
  // introduction.md
  { id: 'introduction/posts-list', site: 'rblog', path: '/r/posts' },
  {
    id: 'introduction/post-form',
    site: 'rblog',
    path: '/r/posts',
    actions: async (page) => {
      await page.getByRole('main').getByRole('row').nth(1).getByRole('link').first().click()
      await page.getByRole('main').getByRole('link', { name: /^Edit$/ }).first().click()
      await page.getByRole('main').locator('form').first().waitFor()
    },
  },
  { id: 'introduction/dashboard', site: 'local', path: '' },
  // security/authentication.md, security/authorization.md
  { id: 'security/sign-in', site: 'rblog', path: '/login', signedOut: true, waitFor: 'form' },
  { id: 'security/forgot-password', site: 'rblog', path: '/forgot-password', signedOut: true, waitFor: 'form' },
  { id: 'security/account', site: 'rblog', path: '/account' },
  // The editor role: its page has no form, only the permission groups.
  {
    id: 'security/roles',
    site: 'local',
    path: '/system/roles',
    fullPage: true,
    actions: async (page) => {
      await page.getByRole('main').getByRole('link', { name: /^editor$/ }).click()
      await page.getByRole('main').getByText('Resource permissions').first().waitFor()
    },
  },
  // getting-started/installation.md
  { id: 'getting-started/sign-in', site: 'local', path: '/login', signedOut: true, waitFor: 'form' },
  // basics/errors.md: a 422 shown in the form (empty title).
  {
    id: 'basics/form-errors',
    site: 'local',
    path: '/r/posts/create',
    actions: async (page) => {
      await page.getByRole('main').getByRole('button', { name: /^(Create|Save)$/ }).first().click()
      await page.getByText(/required|must/i).first().waitFor()
    },
  },
  // admin/overview.md
  { id: 'admin/overview-shell', site: 'local', path: '' },
  { id: 'admin/overview-phone', site: 'local', path: '/r/posts', viewport: 'phone' },
  // admin/resources.md
  { id: 'admin/resources-posts-list', site: 'local', path: '/r/posts' },
  { id: 'admin/resources-record-page', site: 'local', path: '/r/posts/records/2', fullPage: true },
  // admin/tables.md
  // The bare link: the list opens on its default filter (this year's posts), quick ranges below it.
  {
    id: 'admin/tables-posts-filters',
    site: 'local',
    path: '/r/posts',
    actions: async (page) => {
      await page.getByRole('button', { name: 'Last 7 days' }).waitFor()
      await page.getByRole('main').getByRole('row').nth(1).waitFor()
    },
  },
  // Covers drawn for the shot on the newest posts (gradients, uploaded as a user would), removed after.
  {
    id: 'admin/tables-image-column',
    site: 'local',
    path: '/r/posts?filters=none',
    actions: async (page) => {
      const keys = await page.evaluate(async () =>
        (await (await fetch('/admin/api/resources/posts/records?sort=-published_at&per_page=5')).json()).data.map((r) => r.key),
      )
      const colors = [['#0ea5e9', '#6366f1'], ['#f59e0b', '#ef4444'], ['#10b981', '#0ea5e9'], ['#a855f7', '#ec4899'], ['#64748b', '#0f172a']]
      for (const [i, key] of keys.entries()) {
        const png = await page.evaluate(([a, b]) => {
          const canvas = document.createElement('canvas')
          canvas.width = 320
          canvas.height = 320
          const g = canvas.getContext('2d')
          const fill = g.createLinearGradient(0, 0, 320, 320)
          fill.addColorStop(0, a)
          fill.addColorStop(1, b)
          g.fillStyle = fill
          g.fillRect(0, 0, 320, 320)
          g.fillStyle = 'rgba(255,255,255,0.35)'
          g.beginPath()
          g.arc(220, 110, 60, 0, Math.PI * 2)
          g.fill()
          return canvas.toDataURL('image/png').split(',')[1]
        }, colors[i])
        await page.goto(`${page.url().split('/r/')[0]}/r/posts/records/${key}/edit`)
        await page.locator('input[type=file]').first().setInputFiles({ name: `guide-cover-${i + 1}.png`, mimeType: 'image/png', buffer: Buffer.from(png, 'base64') })
        await page.getByRole('img', { name: `guide-cover-${i + 1}.png` }).waitFor()
        await page.getByRole('button', { name: 'Save changes' }).click()
        await page.waitForURL((url) => !url.pathname.endsWith('/edit'))
      }
      await page.goto(`${page.url().split('/r/')[0]}/r/posts?filters=none`)
      await page.getByRole('main').getByRole('row').nth(5).locator('img').first().waitFor()
      await page.waitForFunction(() => [...document.querySelectorAll('main img')].every((i) => i.complete))
    },
    after: async (page) => {
      await page.evaluate(async () => {
        const { csrfToken } = await (await fetch('/admin/api/auth/csrf')).json()
        const headers = { 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' }
        const posts = (await (await fetch('/admin/api/resources/posts/records?sort=-published_at&per_page=5')).json()).data
        for (const post of posts) {
          await fetch(`/admin/api/resources/posts/records/${post.key}`, { method: 'PATCH', headers, body: JSON.stringify({ cover: null }) })
        }
        const media = (await (await fetch('/admin/api/resources/media/records?search=guide-cover-')).json()).data
        for (const item of media) {
          await fetch(`/admin/api/resources/media/records/${item.key}`, { method: 'DELETE', headers })
          await fetch(`/admin/api/resources/media/records/${item.key}/force`, { method: 'DELETE', headers })
        }
      })
    },
  },
  // admin/actions.md
  {
    id: 'admin/actions-row',
    site: 'local',
    path: '/r/posts',
    actions: async (page) => {
      await page.getByRole('main').getByRole('row').nth(1).getByRole('button', { name: /more|actions/i }).first().click()
      await page.getByRole('menu').waitFor()
    },
  },
  {
    id: 'admin/actions-bulk-bar',
    site: 'local',
    path: '/r/posts',
    actions: async (page) => {
      const rows = page.getByRole('main').getByRole('row')
      for (const n of [2, 3, 4]) await rows.nth(n).getByRole('checkbox').check()
      await page.getByRole('button', { name: /^Publish$/ }).waitFor()
    },
  },
  {
    id: 'admin/actions-form-dialog',
    site: 'local',
    path: '/r/posts',
    actions: async (page) => {
      const rows = page.getByRole('main').getByRole('row')
      for (const n of [1, 2]) await rows.nth(n).getByRole('checkbox').check()
      await page.getByRole('button', { name: /^Move to category/ }).click()
      await page.getByRole('dialog').waitFor()
    },
  },
  // admin/authorization.md: the editor's own posts.
  { id: 'admin/authorization-editor-view', site: 'local', account: 'editor', path: '/r/posts' },
  {
    id: 'admin/tables-phone',
    site: 'local',
    path: '/r/posts',
    viewport: 'phone',
    actions: async (page) => {
      await page.getByRole('main').getByRole('columnheader', { name: 'Title' }).evaluate((el) => {
        el.scrollIntoView({ block: 'start' })
        // Below the sticky top bar, with the filters' end above.
        window.scrollBy(0, -140)
      })
    },
  },
  // admin/relationships.md
  { id: 'admin/relationships-has-many', site: 'local', path: '/r/categories/records/1', fullPage: true },
  {
    id: 'admin/relationships-tags',
    site: 'local',
    path: '/r/posts/records/2',
    actions: async (page) => {
      await page.getByRole('main').getByRole('heading', { name: 'Tags' }).scrollIntoViewIfNeeded()
      await page.getByRole('main').getByRole('button', { name: /^Attach$/ }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByText('Design').click()
      await dialog.getByLabel('Position').fill('3')
    },
  },
  // admin/forms.md
  { id: 'admin/forms-editor-layout', site: 'local', path: '/r/categories/records/2/edit' },
  {
    id: 'admin/forms-post-tabs',
    site: 'local',
    path: '/r/posts/records/2/edit',
    actions: async (page) => {
      await page.getByRole('tab', { name: 'Publishing' }).click()
    },
  },
  // admin/custom-fields.md
  { id: 'admin/custom-widget', site: 'local', path: '/r/categories/records/2/edit', element: 'main form' },
  // The widget's script refused: the stored value, read-only.
  {
    id: 'admin/custom-widget-fallback',
    site: 'local',
    path: '/r/categories',
    element: 'main form',
    actions: async (page) => {
      await page.route(/demo-color/, (route) => (route.request().resourceType() === 'script' ? route.abort() : route.continue()))
      await page.goto(page.url().replace(/\/r\/categories$/, '/r/categories/records/2/edit'))
      await page.locator('main form').waitFor()
    },
  },
  // admin/customizing.md, admin/react-pages.md
  { id: 'admin/custom-page', site: 'local', path: '/p/post-stats' },
  {
    id: 'admin/script-page',
    site: 'local',
    path: '/p/live',
    settle: 2500,
    actions: async (page) => {
      await page.getByRole('textbox', { name: 'Message' }).fill('Hello from the guide')
      await page.getByRole('button', { name: 'Send' }).click()
      await page.getByText('Hello from the guide').waitFor()
    },
  },
  { id: 'admin/react-page', site: 'local', path: '/p/react-demo' },
  // The forms' widgets (ui 5) in an extension's own editor.
  {
    id: 'admin/react-page-widgets',
    site: 'local',
    path: '/p/react-demo/widgets',
    element: 'main .demo-widgets',
    actions: async (page) => {
      await page.getByRole('textbox', { name: 'Content' }).click()
      await page.keyboard.type('Answers are checked when the quiz is saved.')
      await page.getByRole('textbox', { name: 'Text' }).first().fill('Paris')
      await page.getByRole('textbox', { name: 'Text' }).nth(1).fill('Lyon')
    },
  },
  // admin/virtual-fields.md: a category's highlights (written to the local demo, removed after).
  {
    id: 'admin/virtual-fields',
    site: 'local',
    path: '/r/categories/records/2/edit',
    element: '.demo-highlights',
    actions: async (page) => {
      await page.evaluate(async () => {
        const doc = (t) => ({ type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] })
        const highlights = [
          { title: 'Weekly releases', text: doc('A short note on every release, with upgrade steps.'), image: null },
          { title: 'Migration guides', text: doc('Step by step, from the previous version.'), image: null },
        ]
        const { csrfToken } = await (await fetch('/admin/api/auth/csrf')).json()
        const saved = await fetch('/admin/api/resources/categories/records/2', {
          method: 'PATCH',
          headers: { 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ highlights }),
        })
        if (!saved.ok) throw new Error(`saving the sample highlights: ${saved.status} ${await saved.text()}`)
      })
      await page.reload()
      await page.getByRole('textbox', { name: 'Title *' }).first().waitFor()
    },
    after: async (page) => {
      await page.evaluate(async () => {
        const { csrfToken } = await (await fetch('/admin/api/auth/csrf')).json()
        await fetch('/admin/api/resources/categories/records/2', {
          method: 'PATCH',
          headers: { 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ highlights: [] }),
        })
      })
    },
  },
  // digging-deeper/encryption.md
  { id: 'digging-deeper/encrypted-fields', site: 'local', path: '/r/integrations/records/1/edit' },
  // admin/admin-routes.md, admin/media.md, admin/users-roles.md: the editor role.
  {
    id: 'admin/admin-routes-roles',
    site: 'local',
    path: '/system/roles/3',
    waitFor: 'text=Resource permissions',
    actions: async (page) => {
      await page.getByRole('button', { name: /^Live/ }).click()
      await page.getByText('Use live demos').scrollIntoViewIfNeeded()
    },
  },
  {
    id: 'admin/media-roles',
    site: 'local',
    path: '/system/roles/3',
    waitFor: 'text=Resource permissions',
    element: 'fieldset:has-text("Manage every file")',
  },
  {
    id: 'admin/roles-matrix',
    site: 'local',
    path: '/system/roles/3',
    waitFor: 'text=Resource permissions',
    actions: async (page) => {
      await page.getByRole('button', { name: 'Start from preset' }).click()
    },
  },
  // admin/media.md
  { id: 'admin/media-library', site: 'local', path: '/r/media' },
  // Mountain lake (uploaded for the guide): its file, details and form.
  {
    id: 'admin/media-record',
    site: 'local',
    path: '/r/media',
    actions: async (page) => {
      const key = await page.evaluate(async () => {
        const items = (await (await fetch('/admin/api/resources/media/records?search=Mountain')).json()).data
        return items.find((m) => m.title === 'Mountain lake').key
      })
      await page.goto(`${page.url()}/records/${key}`)
      await page.getByText('Alternative text').waitFor()
    },
  },
  {
    id: 'admin/media-picker',
    site: 'local',
    path: '/r/posts/records/6/edit',
    actions: async (page) => {
      await page.getByRole('main').getByRole('button', { name: /^Media library$/ }).first().click()
      await page.getByRole('dialog').waitFor()
    },
  },
  { id: 'admin/media-unavailable', site: 'local', path: '/r/posts/records/4', waitFor: 'text=File unavailable' },
  {
    id: 'admin/rich-text-editor',
    site: 'local',
    path: '/r/posts/records/2/edit',
    element: '[role="toolbar"] >> xpath=..',
    // Content showing the editor's nodes (written to the local demo, then shown).
    actions: async (page) => {
      await page.evaluate(async () => {
        const text = (t, ...marks) => ({ type: 'text', text: t, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) })
        const p = (...content) => ({ type: 'paragraph', content })
        const cell = (type, t) => ({ type, content: [p(text(t))] })
        const row = (type, a, b) => ({ type: 'tableRow', content: [cell(type, a), cell(type, b)] })
        const content = {
          type: 'doc',
          version: 4,
          content: [
            { type: 'heading', attrs: { level: 2 }, content: [text('Release notes')] },
            p(text('This release brings '), text('faster builds', 'bold'), text(' and a new '), text('import', 'underline'), text(' flow. Save with '),
              { type: 'app.kbd', attrs: { keys: 'Ctrl+S' } }, text('; area in m'), text('2', 'superscript'), text('.')),
            { type: 'table', content: [row('tableHeader', 'Feature', 'Status'), row('tableCell', 'CSV import', 'Ready'), row('tableCell', 'Scheduled posts', 'In review')] },
            { type: 'embed', attrs: { provider: 'youtube', id: 'aqz-KE-bpKQ' } },
            p(text('Builds take '), { type: 'math', attrs: { latex: '\\frac{3}{4}' } }, text(' of the time they took.')),
            { type: 'callout', attrs: { tone: 'info' }, content: [p(text('Upgrade notes are in the guide.'))] },
          ],
        }
        const { csrfToken } = await (await fetch('/admin/api/auth/csrf')).json()
        const saved = await fetch('/admin/api/resources/posts/records/2', {
          method: 'PATCH',
          headers: { 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ content }),
        })
        if (!saved.ok) throw new Error(`saving the sample content: ${saved.status}`)
      })
      await page.reload()
      await page.getByRole('textbox', { name: 'Content' }).locator('.demo-kbd').waitFor()
    },
    settle: 1500,
  },
  // The formula dialog: palette, LaTeX, live preview.
  {
    id: 'admin/rich-text-formula',
    site: 'local',
    path: '/r/posts/records/2/edit',
    element: 'dialog[open]',
    actions: async (page) => {
      await page.getByRole('textbox', { name: 'Content' }).click()
      await page.getByRole('button', { name: 'Formula' }).click()
      await page.getByRole('dialog', { name: 'Formula' }).getByLabel('Formula (LaTeX)').fill('A = \\frac{1}{2} b h + 2\\frac{1}{4}')
      await page.getByRole('dialog', { name: 'Formula' }).locator('math mfrac').nth(1).waitFor()
    },
  },
  // admin/import-export.md
  {
    id: 'admin/export-list',
    site: 'local',
    path: '/r/posts?per_page=10',
    fullPage: true,
    actions: async (page) => {
      // The panel offers a background export only past the inline limit: ask for one directly.
      await page.evaluate(async () => {
        const { csrfToken } = await (await fetch('/admin/api/auth/csrf')).json()
        const headers = { 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' }
        await fetch('/admin/api/resources/posts/exports?filter%5Bpublished%5D%5Beq%5D=true', { method: 'POST', headers, body: '{}' })
      })
      await page.reload()
      await page.getByText('Exports', { exact: true }).waitFor()
    },
    settle: 2500,
  },
  // admin/users-roles.md
  {
    id: 'admin/users-invite',
    site: 'local',
    path: '/system/users/create',
    actions: async (page) => {
      await page.getByLabel('Name').fill('Grace Writer')
      await page.getByLabel('Email').fill('grace@example.test')
      await page.getByLabel('Send an invitation instead of setting a password').check()
      await page.getByText('editor', { exact: true }).click()
    },
  },
  // After an invitation (users-invite saves one when run with `invite`).
  {
    id: 'admin/users-list',
    site: 'local',
    path: '/system/users/create',
    actions: async (page) => {
      if (await page.evaluate(async () => (await (await fetch('/admin/api/system/users?search=grace')).text()).includes('grace@'))) {
        await page.goto(page.url().replace(/\/create$/, ''))
        return
      }
      await page.getByLabel('Name').fill('Grace Writer')
      await page.getByLabel('Email').fill('grace@example.test')
      await page.getByLabel('Send an invitation instead of setting a password').check()
      await page.getByText('editor', { exact: true }).click()
      await page.getByRole('button', { name: /^(Send the invitation|Create user)$/ }).click()
      await page.waitForURL((url) => !url.pathname.endsWith('/create'))
      await page.goto(page.url().replace(/\/system\/users.*$/, '/system/users'))
      await page.getByText('Grace Writer').waitFor()
    },
  },
  { id: 'admin/account', site: 'local', path: '/account' },
  // admin/settings.md
  // A logo picked from the library (not saved).
  {
    id: 'admin/settings-site',
    site: 'local',
    path: '/settings/site',
    fullPage: true,
    actions: async (page) => {
      await page.getByRole('main').getByRole('button', { name: /^Media library$/ }).click()
      const dialog = page.getByRole('dialog')
      // The picker opens on the logo's collection (branding): every file instead.
      await dialog.getByLabel('Collection').selectOption({ label: 'All files' })
      await dialog.getByText('Mountain lake').click()
      await dialog.getByRole('button', { name: /^Use$/ }).click()
      await dialog.waitFor({ state: 'hidden' })
    },
  },
  // The mail password set, then Replace: the new value, Clear and Undo.
  {
    id: 'admin/settings-secret',
    site: 'local',
    path: '/settings/site',
    element: 'main form',
    actions: async (page) => {
      await page.getByRole('main').getByRole('button', { name: 'Replace' }).click()
    },
  },
  // Saved meanwhile by another tab: the tagline changes underneath, then this page saves.
  {
    id: 'admin/settings-stale',
    site: 'local',
    path: '/settings/site',
    actions: async (page) => {
      await page.evaluate(async () => {
        const { csrfToken } = await (await fetch('/admin/api/auth/csrf')).json()
        const current = await (await fetch('/admin/api/settings/site')).json()
        await fetch('/admin/api/settings/site', {
          method: 'PUT',
          headers: { 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ version: current.version, data: { tagline: `Saved in another tab ${Date.now()}` } }),
        })
      })
      await page.getByLabel('Tagline').fill('News and guides')
      await page.getByRole('button', { name: 'Save settings' }).click()
      await page.getByText('Someone else saved these settings meanwhile.').waitFor()
    },
    // No tagline again (other shots show the page).
    after: async (page) => {
      await page.evaluate(async () => {
        const { csrfToken } = await (await fetch('/admin/api/auth/csrf')).json()
        const current = await (await fetch('/admin/api/settings/site')).json()
        await fetch('/admin/api/settings/site', {
          method: 'PUT',
          headers: { 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ version: current.version, data: { tagline: null } }),
        })
      })
    },
  },
  { id: 'admin/settings-mail', site: 'local', path: '/settings/mail', fullPage: true },
  // admin/realtime.md
  {
    id: 'admin/realtime-live',
    site: 'local',
    path: '/p/live',
    settle: 2500,
    actions: async (page) => {
      await page.getByRole('textbox', { name: 'Message' }).fill('Hello from the guide')
      await page.getByRole('button', { name: 'Send' }).click()
      await page.getByText('Hello from the guide').waitFor()
    },
  },
  // digging-deeper
  { id: 'digging-deeper/schedules-page', site: 'local', path: '/system/schedules' },
  // Needs a failed job: run with LOCAL_ADMIN pointing at a demo whose SMTP port is closed,
  // after a password reset request (5 attempts, about 3 minutes).
  { id: 'digging-deeper/queue-page', site: 'local', path: '/system/queue' },
  // operations/mail.md: run with LOCAL_ADMIN pointing at a demo whose SMTP port is closed
  // (smtp_connect, shown as its message).
  {
    id: 'operations/mail-test',
    site: 'local',
    path: '/settings/mail',
    element: 'div.rounded-xl:has(h2:text-is("Test mail"))',
    actions: async (page) => {
      await page.getByLabel('Recipient address').fill('someone@example.test')
      await page.getByRole('button', { name: 'Send test mail' }).click()
      await page.getByRole('main').getByRole('alert').waitFor()
    },
  },
  // admin/import-export.md: a CSV file mapped and checked (one row without a name), not imported.
  {
    id: 'admin/import-dialog',
    site: 'local',
    path: '/r/tags/import',
    fullPage: true,
    actions: async (page) => {
      const csv = 'name,notes\nTesting,QA topics\nPerformance,Speed and memory\n,Missing name\nRust,Already there\n'
      await page.getByLabel('CSV file').setInputFiles({ name: 'tags.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) })
      await page.getByRole('button', { name: /^Upload$/ }).click().catch(() => {})
      await page.getByRole('button', { name: /^Check$/ }).click()
      await page.getByText(/rows can be imported/).waitFor()
    },
    // Remove the imported tags.
    after: async (page) => {
      await page.evaluate(async () => {
        const { csrfToken } = await (await fetch('/admin/api/auth/csrf')).json()
        const tags = (await (await fetch('/admin/api/resources/tags/records?per_page=100')).json()).data
        for (const tag of tags.filter((t) => ['Testing', 'Performance'].includes(t.title)))
          await fetch(`/admin/api/resources/tags/records/${tag.key}`, { method: 'DELETE', headers: { 'X-CSRF-Token': csrfToken } })
      })
    },
  },
  // admin/i18n.md: Vietnamese, chosen on the Account page, switched back to English after each.
  {
    id: 'admin/i18n-account',
    site: 'local',
    path: '/account',
    actions: async (page) => {
      await page.getByLabel('Language').selectOption('vi')
      await page.getByText('Tài khoản của bạn').first().waitFor().catch(() => {})
    },
    after: english,
  },
  {
    id: 'admin/i18n-vietnamese',
    site: 'local',
    path: '/account',
    actions: async (page) => {
      await page.getByLabel('Language').selectOption('vi')
      await page.goto(page.url().replace(/\/account$/, '/r/posts'))
      await page.getByRole('main').getByRole('row').nth(1).waitFor()
    },
    after: english,
  },
  {
    id: 'admin/i18n-validation',
    site: 'local',
    path: '/account',
    actions: async (page) => {
      await page.getByLabel('Language').selectOption('vi')
      await page.goto(page.url().replace(/\/account$/, '/r/categories/create'))
      await page.getByRole('main').locator('form').waitFor()
      // The slug filled, the name left empty: the required message.
      await page.getByRole('main').getByRole('textbox').nth(1).fill('tin-tuc')
      await page.getByRole('main').locator('form button[type=submit]').first().click()
      await page.getByRole('main').locator('form').getByText(/không được để trống/).first().waitFor()
    },
    after: english,
  },
  // admin/tables.md: option labels (the tags' kinds as colored badges) and a date format.
  { id: 'admin/tables-option-labels', site: 'local', path: '/r/tags', element: 'main' },
  {
    id: 'admin/tables-date-format',
    site: 'local',
    path: '/r/posts?per_page=10',
    element: 'main table',
    actions: async (page) => {
      await page.getByRole('main').getByRole('row').nth(1).waitFor()
    },
  },
  // admin/theming.md: the demo in dark mode.
  { id: 'admin/theme-dark', site: 'local', path: '/r/posts', theme: 'dark' },
  // admin/media.md: collections (the list view, filtered by collection) and the image viewer.
  // The library holds the guide's landscapes, sorted into the demo's collections.
  {
    id: 'admin/media-collections',
    site: 'local',
    path: '/r/media',
    actions: async (page) => {
      await page.getByRole('main').getByRole('button', { name: 'List' }).click()
      await page.getByRole('main').getByRole('columnheader', { name: 'Collection' }).waitFor()
    },
  },
  {
    id: 'admin/media-viewer',
    site: 'local',
    path: '/r/media',
    settle: 800,
    actions: async (page) => {
      // The grid (media-collections leaves the list chosen in this browser).
      await page.getByRole('main').getByRole('button', { name: 'Grid' }).click()
      await page.getByRole('main').getByRole('button', { name: /^View Mountain lake/ }).first().click()
      await page.getByLabel('Image viewer').getByText(/\d+ \/ \d+/).waitFor()
    },
  },
  // admin/forms.md: the categories' posts repeater (a table), a reaction on its
  // rows (a new post switched to published gets a title; not saved), and the
  // tags' options computed on the server (the select drawn open).
  { id: 'admin/forms-repeater-table', site: 'local', path: '/r/categories/records/1/edit', element: 'main form' },
  {
    id: 'admin/forms-child-reactions',
    site: 'local',
    path: '/r/categories/records/1/edit',
    actions: async (page) => {
      const main = page.getByRole('main')
      await main.getByRole('button', { name: 'Add a post' }).click()
      const rows = main.getByRole('listitem')
      await rows.last().getByRole('switch', { name: 'Published' }).click()
      await page.waitForFunction(() => [...document.querySelectorAll('main input')].some((i) => i.value.startsWith('Untitled post')))
      await main.getByRole('button', { name: 'Add a post' }).evaluate((el) => {
        el.scrollIntoView({ block: 'center' })
      })
    },
  },
  {
    id: 'admin/forms-options-fn',
    site: 'local',
    path: '/r/tags/records/4/edit',
    element: 'main form',
    actions: async (page) => {
      const parent = page.getByRole('main').getByRole('combobox', { name: 'Part of' })
      await parent.locator('option', { hasText: 'Rust' }).waitFor({ state: 'attached' })
      await parent.selectOption({ label: 'Rust' })
      // A native select cannot be captured open: shown as a list.
      await parent.evaluate((el) => {
        el.size = el.options.length
        el.style.height = 'auto'
        el.style.backgroundImage = 'none'
      })
    },
  },
  // admin/relationships.md: the Drafts section (a filtered relation).
  {
    id: 'admin/relationships-drafts',
    site: 'local',
    path: '/r/categories/records/1',
    element: 'div.rounded-xl:has(h2:text-is("Drafts"))',
  },
  // admin/infolists.md: a category's posts under it (relationship rows).
  {
    id: 'admin/infolists-relation-rows',
    site: 'local',
    path: '/r/categories/records/1',
    element: 'main div.rounded-xl:has(dt:text-is("Its posts"))',
  },
  // admin/forms.md: the form after Create & continue (writes one quiz question).
  {
    id: 'admin/forms-create-another',
    site: 'lms',
    path: '/r/quiz_questions/create',
    actions: async (page) => {
      const main = page.getByRole('main')
      const lesson = main.getByRole('combobox', { name: /^Lesson/ })
      await lesson.click()
      await page.locator('[role=option]').first().click()
      await main.getByRole('combobox', { name: /^Kind/ }).selectOption({ label: 'Fill in the blanks' })
      await main.getByRole('textbox', { name: /^Prompt/ }).fill('A variable is declared with ____.')
      await main.getByRole('button', { name: 'Create & continue' }).click()
      await page.waitForFunction(() => document.querySelector('main textarea')?.value === '')
    },
    settle: 1500,
  },
  // admin/media.md: numbered blanks, in text and in formulas (written to the local LMS, then shown).
  {
    id: 'admin/rich-text-blanks',
    site: 'lms',
    path: '/r/news/records/1',
    element: 'main dl:has(dt:text-is("Body"))',
    actions: async (page) => {
      await page.evaluate(async () => {
        const text = (t) => ({ type: 'text', text: t })
        const math = (latex) => ({ type: 'math', attrs: { latex } })
        const p = (...content) => ({ type: 'paragraph', content })
        const body = {
          type: 'doc',
          version: 4,
          content: [
            p(text('Fill in the blanks: Rust checks every ||1|| at compile time, and a value has one ||2||.')),
            p(text('Then complete '), math('||3|| \\times 2 = 14'), text(' and '), math('\\frac{||4||}{4} = 5'), text('.')),
          ],
        }
        const { csrfToken } = await (await fetch('/admin/api/auth/csrf')).json()
        const saved = await fetch('/admin/api/resources/news/records/1', {
          method: 'PATCH',
          headers: { 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
          body: JSON.stringify({ body }),
        })
        if (!saved.ok) throw new Error(`saving the sample content: ${saved.status}`)
      })
      await page.reload()
      await page.locator('main math').nth(1).waitFor()
    },
  },
  // examples/lms (enrollment progress and a withdrawal set up for the shots).
  { id: 'admin/slot', site: 'lms', path: '/r/courses/records/1', waitFor: 'text=Average progress' },
  { id: 'admin/custom-cell', site: 'lms', path: '/r/enrollments', settle: 1000 },
  { id: 'admin/theme-sign-in', site: 'lms', path: '/login', signedOut: true, waitFor: 'form' },
  { id: 'admin/theme-scheme-switch', site: 'lms', path: '', element: '[role=group][aria-label="Color scheme"] >> xpath=..' },
  // Light and dark side by side: two shots of the overview, composed on a blank page.
  {
    id: 'admin/theme-light-dark',
    site: 'lms',
    path: '/r/courses',
    element: '#pair',
    actions: async (page) => {
      const light = (await page.screenshot()).toString('base64')
      await page.getByRole('group', { name: 'Color scheme' }).getByRole('button', { name: 'Dark' }).click()
      await page.waitForTimeout(400)
      const dark = (await page.screenshot()).toString('base64')
      // Back to the system scheme (stored in this browser only).
      await page.getByRole('group', { name: 'Color scheme' }).getByRole('button', { name: 'System' }).click()
      await page.goto('about:blank')
      await page.setContent(
        `<body style="margin:0;background:#e4e4e7"><div id="pair" style="display:flex;gap:16px;padding:16px;width:max-content">` +
          `<img style="width:712px;border-radius:8px" src="data:image/png;base64,${light}">` +
          `<img style="width:712px;border-radius:8px" src="data:image/png;base64,${dark}"></div></body>`,
      )
    },
  },
  // admin/dashboard.md, examples/lms.md (enrollments spread over the last weeks for the shots).
  { id: 'admin/dashboard', site: 'lms', path: '', waitFor: 'text=Enrollments per week', settle: 1500 },
  { id: 'examples/lms-dashboard', site: 'lms', account: 'staff', path: '', waitFor: 'text=Enrollments per week', settle: 1500 },
  { id: 'examples/lms-courses-staff', site: 'lms', account: 'staff', path: '/r/courses' },
  { id: 'examples/lms-courses-teacher', site: 'lms', account: 'teacher', path: '/r/courses' },
  // Databases with SeaORM, its capacity set to its active enrollments.
  {
    id: 'examples/lms-enroll-no-seat',
    site: 'lms',
    account: 'staff',
    path: '/r/courses/records/3',
    actions: async (page) => {
      await page.getByRole('main').getByRole('button', { name: /^More actions for Databases/ }).click()
      await page.getByRole('menuitem', { name: /^Enroll a learner/ }).click()
      const dialog = page.getByRole('dialog')
      await dialog.getByRole('combobox', { name: 'Learner' }).click()
      // A learner not enrolled in the course.
      await page.getByRole('option').first().click()
      await dialog.getByRole('button', { name: /^Enroll a learner$/ }).click()
      await dialog.getByText(/no seats left/).waitFor()
    },
  },
  {
    id: 'examples/lms-lessons-move',
    site: 'lms',
    account: 'staff',
    path: '/r/courses/records/1',
    actions: async (page) => {
      await page.getByRole('main').getByRole('button', { name: /^More actions for Lesson 2$/ }).click()
      await page.getByRole('menu').waitFor()
    },
  },
  { id: 'examples/lms-news-editor', site: 'lms', account: 'editor', path: '/r/news/records/1', fullPage: true, settle: 1000 },
  { id: 'examples/lms-course-overview', site: 'lms', account: 'staff', path: '/p/course-overview' },
  { id: 'examples/lms-seats-slot', site: 'lms', account: 'staff', path: '/r/courses/records/1', waitFor: 'text=Average progress' },
  { id: 'examples/lms-progress-cell', site: 'lms', account: 'staff', path: '/r/enrollments', settle: 1000 },
  {
    id: 'digging-deeper/audit-log',
    site: 'lms',
    path: '/system/audit',
    actions: async (page) => {
      // Entries to show: lessons moved up and one renamed (a fresh database has none).
      await page.evaluate(async () => {
        const { csrfToken } = await (await fetch('/admin/api/auth/csrf')).json()
        const headers = { 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' }
        for (const key of ['2', '3']) {
          await fetch('/admin/api/resources/lessons/actions/move_up', {
            method: 'POST',
            headers: { ...headers, 'Idempotency-Key': crypto.randomUUID() },
            body: JSON.stringify({ keys: [key], data: {} }),
          })
        }
        await fetch('/admin/api/resources/lessons/records/3', { method: 'PATCH', headers, body: JSON.stringify({ title: 'Lesson 3 (revised)' }) })
      })
      await page.reload()
      await page.getByLabel('Subject type').fill('lessons')
      await page.getByRole('button', { name: /^Filter$/ }).click()
      await page.getByRole('main').getByText('Action move_up').first().waitFor()
      await page.getByRole('main').getByText('Updated').first().click()
    },
  },
  {
    id: 'digging-deeper/audit-history',
    site: 'lms',
    path: '/r/lessons/records/3',
    // The whole page: the lesson's quiz section sits above the history.
    fullPage: true,
    actions: async (page) => {
      await page.getByRole('button', { name: 'Show history' }).click()
      await page.getByRole('main').getByText('Updated').first().click()
      await page.getByRole('heading', { name: 'History' }).scrollIntoViewIfNeeded()
    },
  },
]

// Back to English on the account (the language is saved on the server).
async function english(page) {
  await page.evaluate(async () => {
    const { csrfToken } = await (await fetch('/admin/api/auth/csrf')).json()
    await fetch('/admin/api/auth/locale', {
      method: 'POST',
      headers: { 'X-CSRF-Token': csrfToken, 'Content-Type': 'application/json' },
      body: JSON.stringify({ locale: 'en' }),
    })
  })
}
