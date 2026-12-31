<div align="center">

<p><img src="./assets/fx-icon.png" alt="Triflare Fx Language Features" width="96" height="96"></p>

# Triflare Fx Language Features

![](https://img.shields.io/github/v/release/triflarejs/fx-language-features-vscode)
![](https://img.shields.io/github/issues/triflarejs/fx-language-features-vscode)
![](https://img.shields.io/github/issues-pr/triflarejs/fx-language-features-vscode)
![](https://github.com/triflarejs/fx-language-features-vscode/actions/workflows/ci.yml/badge.svg)

_Edit, check, build, test, and run Triflare Fx projects in VS Code._

</div>

## Why

Triflare Fx projects mix `.tfx` source files, `fx.yaml` settings, tests, run entry points, and extensions. This extension brings the Fx toolchain into VS Code, so you can write code with full language support, see project problems while you edit, and run tests, headless runs, builds, and packaging without leaving the editor.

## Features

- **Language support:** Syntax highlighting, snippets, completions, hover docs, signature help, parameter inlay hints, semantic highlighting, folding, and document links for `.tfx` files. Covers `??` defaults, `match`, `defer`, and test-language `fake` declarations.
- **Navigation and refactoring:** Go to definition, find references, document and workspace symbols, and rename for project symbols.
- **Checks and lint:** Automatic project checks fill the Problems panel, with quick fixes and **Fix All Lint Issues**. Config validation and completion cover `fx.yaml` and `fx.yml`.
- **Formatting:** Format the current `.tfx` file or the whole project.
- **Tests:** Test Explorer integration, CodeLens buttons to run a test or a run entry, and **Run Tests** / **Run Test File** commands. Supports test fakes with `state.calls` and `state.callCount`, per-test seeds with `with seed`, and `generate.*` inputs. Failure messages include generated values and a replay seed.
- **Headless runs:** Run entry points from the editor with streamed output, input prompts, and a **Stop Run** command.
- **Build and package:** Build `.pmp` archives, package them as a zip or an HTML download page, and decompile `.pmp` or `.sb3` archives back to `.tfx`.
- **Preview:** Build the project and open the PenguinMod editor. On desktop, you can opt in to a local preview server from an installed `fx` CLI.
- **Project view:** A sidebar shows project status, config, sources, targets, tests, runs, extensions, the last build, and any preview server. The status bar shows error and warning counts.
- **Desktop and web:** Runs in desktop VS Code and VS Code Web. Editing, checks, and safe builds work in untrusted workspaces; tests and runs that need network, filesystem, or unsandboxed extension access ask for confirmation first.

## Commands

Open the Command Palette and type `Fx:` to find these commands:

| Command                         | What it does                                              |
| ------------------------------- | --------------------------------------------------------- |
| `Fx: Check Project`             | Run Fx check and update Problems.                         |
| `Fx: Lint Project`              | Show lint findings in the Output channel.                 |
| `Fx: Fix All Lint Issues`       | Apply available lint fixes to project files.              |
| `Fx: Format Project`            | Format all `.tfx` files in the project.                   |
| `Fx: Build Project`             | Build the project to `build/<name>.pmp`.                  |
| `Fx: Run Tests`                 | Run all tests in the project.                             |
| `Fx: Run Test File`             | Run one test file or one selected test.                   |
| `Fx: Run Headless Run`          | Run a run entry point and stream its output.              |
| `Fx: Stop Run`                  | Stop the active test or headless run.                     |
| `Fx: Package Project`           | Write a `.pmp` archive, or a zip or HTML package.         |
| `Fx: Decompile Archive`         | Convert a `.pmp` or `.sb3` archive to `.tfx` source.      |
| `Fx: Open in PenguinMod Editor` | Build the project and open the PenguinMod editor.         |
| `Fx: Insert Block`              | Pick a block from the block catalog and insert a snippet. |
| `Fx: Open Project Config`       | Open `fx.yaml` or `fx.yml`.                               |
| `Fx: Open Built Archive`        | Open the last built archive.                              |
| `Fx: Refresh Project`           | Rescan the project folder and refresh analysis.           |

## Settings

| Setting                     | Default | Description                                                                                     |
| --------------------------- | ------- | ----------------------------------------------------------------------------------------------- |
| `fx.preview.useCli`         | `false` | On desktop, start a local preview server with an installed `fx` CLI. Needs a trusted workspace. |
| `fx.diagnostics.debounceMs` | `400`   | Delay in milliseconds before a background project check runs after an edit.                     |

## Install

You must compile the extension yourself:

```
git clone https://github.com/triflarejs/fx-language-features-vscode.git
cd fx-language-features-vscode
npm install
npm run package
```

Then, open VS Code in the project directory, right-click on the packaged VSIX file, then click "Install Extension VSIX."

## Compatibility

| Runtime  | Supported     |
| -------- | ------------- |
| Node.js  | v26.13+       |
| Deno     | Not supported |
| Bun      | Not supported |
| CommonJS | Not supported |

## Part of Triflare

Triflare Fx Language Features is part of [Triflare](https://github.com/triflarejs), building TypeScript tools for developers. See the [other products](https://github.com/triflarejs).

## Contributing

1. Fork and clone the repo
2. Install dependencies and run the checks:

   ```sh
   npm install
   npm run check   # lint, format and types
   npm test        # unit tests
   ```

3. Open a pull request against `alpha`
