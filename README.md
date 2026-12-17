# OpenDevIDE

A custom VS Code-style Desktop IDE built with **Electron**, **React**, **TypeScript**, **Monaco Editor**, **xterm.js + ConPTY**, and a built-in **AI Coding Agent** compatible with `opencode.json` (OpenAI Responses API `/v1/responses` & Chat Completions API `/v1/chat/completions`).

## Features

- **VS Code Workbench UI**: Custom frameless title bar, Activity Bar, resizable Explorer / Search / Source Control sidebars, Multi-tab Monaco Editor, Split Editor Right (`Ctrl+\`), Monaco Side-by-Side Diff Viewer, Status Bar, Command Palette (`Ctrl+Shift+P`), Quick Open (`Ctrl+P`), and 3 built-in themes (`Dark+`, `One Dark Pro`, `Light+`).
- **Full File System & Explorer**: Open any folder on disk, create/rename/delete files & folders, live directory watching, right-click context menus, Git status badges, and recent workspaces.
- **Global Search & Replace**: Recursive workspace search with Case Sensitive (`Aa`), Whole Word (`ab`), Regex (`.*`), Include/Exclude globs, and Replace All.
- **Source Control (Git)**: Branch indicator, staged/unstaged/untracked lists, Stage/Unstage/Discard/Commit, and click-to-open side-by-side Git Diff View.
- **Integrated Multi-Tab Terminal**: Native Windows ConPTY (`@lydell/node-pty`) + `xterm.js` supporting PowerShell, Command Prompt, and Git Bash, plus live **Problems** (Monaco diagnostics) and **Output** logs.
- **Built-in AI Coding Agent**:
  - Reads `~/.config/opencode/opencode.json` automatically (supports all configured models & reasoning effort variants).
  - **Build Mode**: Autonomous multi-step tool calling (`list_directory`, `read_file`, `search_files`, `write_file`, `edit_file`, `delete_file`, `run_command` with approval prompt) plus one-click **View Diff** & **Revert** on every AI file edit.
  - **Plan Mode**: Read-only codebase inspection and architecture planning.
  - **Ask Mode**: Fast coding Q&A with active file / `@file` / `Ctrl+L` selection context and **Copy / Insert / Apply** actions on code blocks.
  - **Inline AI Edit (`Ctrl+K`)**: Select code in Monaco, describe changes, preview, and Accept/Reject directly inline.

## Commands

```bash
# Run in development mode (Vite HMR + Electron)
npm run dev

# Build and launch desktop app
npm start

# Type-check both renderer & Electron main process
npm run typecheck

# Package Windows installer (.exe) & portable app
npm run dist
```

## AI Provider Configuration (`opencode.json`)

OpenDevIDE automatically reads `~/.config/opencode/opencode.json` (on Windows: `C:\Users\<User>\.config\opencode\opencode.json`). You can also edit the provider Base URL, API Key, API Protocol (`Responses API` vs `Chat Completions`), or raw `opencode.json` directly inside **Settings (`Ctrl+,`) → AI Provider / opencode.json**. See [opencode.example.json](./opencode.example.json) for a template.
