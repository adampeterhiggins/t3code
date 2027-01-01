# Appearance and themes

On web and desktop, open **Settings → Appearance** to choose a theme and follow the system
appearance or stay in light or dark mode. To use different themes for light and dark mode, select
the corresponding preview within each theme. Appearance preferences are saved separately on each
device or browser.

On web and desktop, use **Change theme** in the command palette to select a theme without leaving chat.
Press **Cmd+Option+A** on macOS or **Ctrl+Alt+A** on Windows/Linux to open the theme picker directly.
Use **Change appearance** in the command palette to choose System, Light, or Dark independently of
the theme. **Cmd+Option+Shift+A** on macOS or **Ctrl+Alt+Shift+A** on Windows/Linux cycles through
those modes. Customize these shortcuts under **Settings → Keybindings**.

On mobile, open **Settings → Appearance**. Mobile has its own themes and text,
code, and terminal preferences. Themes shared by your connected environments appear alongside
them; mobile does not follow an environment's default theme. Choose **Add theme** to create a theme,
or to add a T3 Code or VS Code theme from a file or copied JSON. A new theme needs only a background
and an accent color; turn on **Edit every color** to set the rest. Use the menu on a theme's card to
edit, [share](#share-a-custom-theme), or remove it.
**Contrast** works as it does on desktop and is set separately on each device.

On Android 12 or newer, choose the **Material You** theme in Appearance to use colors from
your wallpaper. Selecting another theme replaces those colors. Like other themes, Material You
can be selected separately for light and dark appearances.
Android uses **Material You Layout** by default unless you have turned it off in Appearance.
It changes shapes, spacing, and controls independently
of the selected theme.

To replace the desktop interface with your own build or try live edits, see [Custom frontends on desktop](./custom-frontends.md).

## Composer context

Git-backed projects show branch and worktree controls below the composer while you create a thread.
The controls retreat as the composer docks after you send the first message.

Turn on **Composer context** to keep those controls visible after the thread starts. This preference
applies to the web and desktop clients.

## Math

Turn on **Render math** in **Settings → Appearance** to typeset LaTeX in agent replies and Markdown
previews on web, desktop, and mobile. It reads `$…$`, `$$…$$`, `\(…\)`, and `\[…\]`, outside of code.
Fenced `math` blocks also render. Formulas work in tables, including absolute-value bars.
Dollar amounts such as `$5 and $10` stay text; write `\$` to keep any other dollar sign literal.
Wide formulas scroll horizontally while the surrounding text wraps. Copying a formula or
exporting a table preserves the TeX.

The composer and sent prompts keep TeX as source, including when rich text is enabled. The Render math
preference is saved separately on each device.

## Motion

The main sidebar, right panel, and terminal drawer open and close immediately by default. Move the
**Panel animations** slider above 0 ms to add motion, up to 400 ms, unless reduced motion is enabled
in your operating system. Moving between threads always snaps to the selected thread's panel state
without replaying its transitions.

## Custom themes

On web and desktop, choose **Create theme** to adjust a palette, or import a T3 Code or VS Code
theme. An imported VS Code theme also colors code with its syntax colors. The theme editor's color picker lets you select an area of the app to find the color to
change. Export your theme as JSON to share it.

Themes also carry the terminal's 16 ANSI colors. Importing a VS Code theme brings its
`terminal.ansi*` colors, and the editor's advanced view lists them under **Terminal colors**.

### Share a custom theme

To use a custom theme on your other devices, choose **Share** (the cloud icon) on its card. This
publishes it to the environment the app runs on, so every web, desktop, and mobile client of that
environment can select it. After editing a shared theme, choose **Share** again to update the
shared copy. **Stop sharing** removes it from other clients' lists. Mobile keeps a copy of a
shared theme you select, so it still applies offline.

On mobile, the same choices are in the menu on a theme's card, and a cloud icon marks a shared theme.
A theme you create on mobile is shared with your connected environments straight away, and editing a
shared theme updates the shared copy. A theme you import stays on the device until you choose
**Share theme**. Without a connected environment, or without permission to change its settings, themes
are saved on the device only. Removing a shared theme on mobile removes it from your environments too.

Edits made to a shared theme on another device replace your copy, unless you have changed your
copy since it was last shared; then its card offers to update the shared copy instead.

### Sync your theme across devices

Turn on **Sync theme across devices** in **Settings → Appearance** on each device that should
match. Picking a theme on any of them switches the others, including separate light and dark
choices; System, Light, or Dark mode stays per device. Picking a custom theme shares it. A device
that cannot show the picked theme, such as Material You on desktop, keeps its own for that
appearance. When you turn sync on, the device adopts the current synced theme, or starts the sync
with its own if there is none.

## Terminal

On web and desktop, set **Terminal font** in **Settings → Appearance** with **Advanced** typography
turned on. **Terminal line height** sets the row height as a multiple of the font size; VS Code and
Cursor multiply the font's natural line height instead, so the same number gives shorter rows here.
**Terminal cursor** chooses a block, bar, or underline cursor. Programs that set their own cursor
shape, such as an editor's insert mode, still take priority.

### Custom CSS

For a change that colors cannot make, open **Custom CSS** in the theme editor. The CSS is saved with
the theme, applies after T3 Code's own styles on web and desktop, and is included in exports. Use
`.dark` or `:root:not(.dark)` to target one appearance.

Custom CSS cannot load files. `@import`, `image-set()`, and `url()` are ignored, except `url()`
with a `data:` address or an `#id`. This keeps an imported theme from sending what is on your screen
to another site. For a full-size image, use a [background image](#background-image).

Class names in the app change between releases. For rules that keep working, target `data-slot`
and other `data-` attributes, such as `[data-chat-header]` or `[data-slot="button"]`.

If a rule hides something you need, run `t3 theme set t3-chat` on the server to switch to a
built-in theme, or press **Cmd+Option+A** on macOS or **Ctrl+Alt+A** on Windows/Linux to pick
another theme.

### Ask an agent

An agent on the same machine as the server can restyle T3 Code for you. Ask it to change the look,
for example "make T3 Code's chat header taller" or "give T3 Code a solarized theme". It publishes
an [environment theme](#environment-themes) with colors and CSS, and web and desktop clients of that
server switch to it. It can also switch them to light, dark, or system mode. The thread must run
in Full access. Ask the agent to set a built-in theme to undo it.

You can also ask the agent to arrange thread rows in the sidebar and mobile thread list.
Try “put the branch on the top line and hide the project name.” Each device applies the layout
once. Later edits in **Settings → Appearance** or **Settings → Thread rows** on mobile take
precedence.

## Environment themes

Environment themes and defaults come from the server serving your web app or the desktop app's
main local environment. With the desktop app's local environment off, they come from the
[background service](./background-service.md) on the same machine while the app is connected to
it. app.t3.codes and other connections do not use them.

Select a published theme in **Settings → Appearance** to follow its palette as the server updates
it. **Duplicate** makes an independent copy you can edit. A saved custom theme with the same ID
takes precedence. If the server stops publishing the selected theme, T3 Code falls back to its
standard theme.

Run this on the server to set a default and switch connected clients to it:

```bash
t3 theme set nightfall
```

Clients that are offline apply it when they reconnect. Each client applies the setting once;
choosing another theme afterward sticks until the next `t3 theme set`. Run the command again to
reapply it, even if the name is unchanged.

`t3 theme clear` removes the default without changing anyone's current theme. `t3 theme show` lists
the default and published themes.

### Publish a theme

Save a theme exported from T3 Code into `~/.t3/userdata/themes/` on the server, or the `themes`
directory under your custom state directory. The filename supplies the theme ID: `nightfall.json`
can be selected with `t3 theme set nightfall`. Keep the filename stable when updating its colors.
Do not use `system`, `light`, `dark`, or a built-in theme's ID.

For an integration that generates a palette, this shorter format also works:

```json
{
  "name": "Nightfall",
  "appearance": "dark",
  "canvas": "#1a1b26",
  "accent": "#7aa2f7",
  "colors": {
    "terminalSelection": "#292e42",
    "error": "#f7768e"
  }
}
```

Set `appearance` to `light` or `dark` and supply hex colors for `canvas` and `accent`. T3 Code
generates the rest. The optional `colors` overrides use the names in the theme editor's advanced
view. An optional `css` string adds [custom CSS](#custom-css).

Write updates to a temporary file and rename it into place so clients never read a partial theme.
Invalid files are not published.

### Background image

A published theme can have a full-size background image. Ask an agent, for example "use
~/Pictures/wallpaper.jpg as T3 Code's background", or save a JPEG, PNG, or WebP file of up to
16 MB beside the theme file: `nightfall.jpg` beside `nightfall.json`. The theme's CSS decides
where the image shows:

```css
[data-workspace-area="conversation"] {
  background: var(--theme-background-image) center / cover no-repeat;
}
```

Delete the image file to remove it.
