# Font Quick Picker for Illustrator

[日本語](README.md) | English

A font picker panel (CEP extension) for Adobe Illustrator. It searches installed fonts by Japanese name, English name, or PostScript name, and applies the chosen font to the selected text while you compare previews.

> This is an unofficial tool made by an individual. It is not affiliated with, endorsed by, or guaranteed by Adobe, Morisawa, Google, Apple, or any other company.
> The panel does not update itself, and it does not download or run external files.

> [!NOTE]
> The panel's user interface is currently available in Japanese only. Panel labels below are given in Japanese with an English description.

## Features

- A list of installed fonts (with previews, or names only) and side-by-side comparison with your own sample text
- Copy the selected text into the sample text
- Filters for Japanese, Latin, and composite fonts, and Latin classifications such as Serif and Sans
- Search by font name, jump to the font in use, favorites, recently used fonts, newly added fonts, and hiding fonts you do not need
- Expand a family's weights in an accordion and pick one
- While text is selected, a single click applies the font
- Source badges (Adobe Fonts, Morisawa, Google Fonts, and others) that you can click for a summary of usage rights by purpose

For detailed operation, see [font-quick-picker/README.md](font-quick-picker/README.md) (Japanese). For the change history, see [CHANGELOG.md](font-quick-picker/CHANGELOG.md) (Japanese).

## Requirements

- macOS (Windows is not supported or tested)
- Adobe Illustrator 2021 (v25.3) or later

## Installation

1. Download `FontQuickPicker-vX.Y.Z.zxp` from [Releases](https://github.com/git00152/illustrator-font-quick-picker/releases/latest).
2. (Optional) Check that the file matches the SHA-256 listed in the release notes.
   ```sh
   shasum -a 256 ~/Downloads/FontQuickPicker-vX.Y.Z.zxp
   ```
3. Install it in one of these ways:
   - With the Unified Plugin Installer Agent included with Creative Cloud
     ```sh
     "/Library/Application Support/Adobe/Adobe Desktop Common/RemoteComponents/UPI/UnifiedPluginInstallerAgent/UnifiedPluginInstallerAgent.app/Contents/MacOS/UnifiedPluginInstallerAgent" --install ~/Downloads/FontQuickPicker-vX.Y.Z.zxp
     ```
   - By dropping the ZXP onto a ZXP installer app (such as ZXP Installer by aescripts)
4. Restart Illustrator and open **Window > Extensions > Font Quick Picker**.

### Uninstall

Quit Illustrator and delete the `Font Quick Picker` folder (or `com.git00152.fontquickpicker`, depending on how it was installed). The folder is in one of these locations:

- `~/Library/Application Support/Adobe/CEP/extensions/`
- `/Library/Application Support/Adobe/CEP/extensions/`

Settings and caches are stored in `~/Library/Application Support/FontQuickPicker/`. Delete that folder if you no longer need it.

## Privacy and behavior

- To build the font list, the panel reads only the name and metadata tables of font files in your font folders. For typefaces that cannot be shown through the OS, it loads the whole font file into memory to draw the preview. In either case it does not modify or copy font files. Symbolic links are followed to the files they point to.
- The panel does not read Adobe Fonts font files, because the Adobe Fonts terms allow access only through Adobe's own means. For typefaces the panel cannot draw directly, it has Illustrator draw the sample text in a temporary document and shows that image. This happens only while you are using the panel (when it has focus, when the mouse pointer has stayed over it for a second, or when you scroll or click in it). The temporary document has no window and is closed without saving. Where Illustrator cannot do this, the window may switch briefly while an image is being made.
- Settings, favorites, and caches (including preview images) are stored on this Mac in `~/Library/Application Support/FontQuickPicker/` and are never sent anywhere.
- The panel makes no network connections. Only when you click a source link in a popup does it open that page in your default browser.

## About the rights information

The rights information in the source badge popups summarizes each provider's published terms, and the popup shows the date it was checked. Terms can change, and this is not legal advice. Always check each provider's current terms before using a font in a project. The source itself is also an estimate based on the notices inside the font file and where the file is stored.

## Support

This is a personal project. Responses to issues and pull requests, and ongoing maintenance, are not guaranteed. To report a security issue, see [SECURITY.md](SECURITY.md).

## License

[MIT License](LICENSE)
