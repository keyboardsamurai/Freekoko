# Third-party notices

freekoko bundles and/or depends on the following third-party components. Their individual licenses apply to the portions of this distribution that they govern. Where a license requires attribution, it is provided below. All permissive licenses referenced here allow commercial use, modification, and redistribution under the stated terms.

## Bundled at runtime

### Kokoro-82M TTS model
- **Source:** https://huggingface.co/hexgrad/Kokoro-82M
- **License:** Apache License 2.0
- **Author:** hexgrad
- **Use in freekoko:** the `.safetensors` model weights and voice embeddings are downloaded at build time and shipped inside the distributable `.app`. freekoko does not modify the weights.

### Kartoffel-TinyVoca-Nano (German TTS model)

- **Author:** Sebastian Bodza (SebastianBodza)
- **Source:** https://huggingface.co/SebastianBodza/Kartoffel-TinyVoca-Nano
- **License:** Creative Commons Attribution 4.0 International (CC BY 4.0)
- **License URL:** https://creativecommons.org/licenses/by/4.0/
- **Use in freekoko:** Bundled for local German text-to-speech synthesis.
- **Modifications:** None.

Pinned commit: `fe5ae11e83c24ca3f5fd30f23a6337f861838108`. Some files are renamed (`onnx/*.onnx` and `src/dizione/` lose their parent directory) but are otherwise unmodified.

### German pronunciation lexicon
- **Source:** German Wiktionary (https://de.wiktionary.org) and WikiPron (https://github.com/CUNY-CL/wikipron), as compiled in the Kartoffel-TinyVoca-Nano repository
- **License:** Creative Commons Attribution-ShareAlike (CC BY-SA), https://creativecommons.org/licenses/by-sa/4.0/
- **Author:** Wiktionary contributors
- **Use in freekoko:** `dizione/built/lexicon.tsv`, shipped unmodified with the German model.

### dizione (text frontend)
- **Source:** https://github.com/n4ze3m/dizione
- **License:** Apache License 2.0 (full text below)
- **Author:** n4ze3m
- **Use in freekoko:** the German version from the Kartoffel-TinyVoca-Nano repository converts text to phonemes. Its data files ship unmodified. Its Python code is modified: freekoko ports it to Swift in `freekoko-sidecar/Packages/Dizione`.

### tiny-voca
- **Source:** https://github.com/n4ze3m/tiny-voca
- **License:** Apache License 2.0 (full text below)
- **Author:** n4ze3m
- **Use in freekoko:** the project that Kartoffel-TinyVoca-Nano is based on. The tokenizer from its Python code is modified: freekoko ports it to Swift in `freekoko-sidecar/Packages/Dizione`.

### ONNX Runtime
- **Source:** https://github.com/microsoft/onnxruntime
- **Binary:** static library from https://github.com/csukuangfj/onnxruntime-libs, release v1.32.0
- **License:** MIT
- **Copyright:** Microsoft Corporation
- **Use in freekoko:** statically linked into the Swift sidecar; runs the German model on the CPU.

### KokoroSwift (inference library)
- **Source:** https://github.com/keyboardsamurai/kokoro-voice (`LocalPackages/kokoro-ios/`)
- **License:** MIT
- **Use in freekoko:** linked as a Swift Package Manager dependency in `freekoko-sidecar/Package.swift`. Provides the MLX-based Kokoro inference pipeline that the Swift sidecar calls via `KokoroEngine`.

### MLX Swift
- **Source:** https://github.com/ml-explore/mlx-swift
- **License:** MIT
- **Copyright:** Apple Inc.
- **Use in freekoko:** transitively linked through KokoroSwift for on-device tensor operations on Apple Silicon GPUs.

### MisakiSwift (English G2P)
- **Source:** https://github.com/mlalma/MisakiSwift
- **License:** MIT
- **Use in freekoko:** transitively linked through KokoroSwift for grapheme-to-phoneme conversion on English text.

### MLXUtilsLibrary
- **Source:** https://github.com/mlalma/MLXUtilsLibrary
- **License:** MIT
- **Use in freekoko:** transitively linked through KokoroSwift for npz file loading and MLX utilities.

### Hummingbird 2 (Swift HTTP server)
- **Source:** https://github.com/hummingbird-project/hummingbird
- **License:** Apache License 2.0
- **Use in freekoko:** HTTP server in the Swift sidecar (`freekoko-sidecar`) exposing the `/tts`, `/voices`, `/health` endpoints on `localhost:5002`.

### swift-argument-parser
- **Source:** https://github.com/apple/swift-argument-parser
- **License:** Apache License 2.0
- **Copyright:** Apple Inc.
- **Use in freekoko:** CLI argument parsing in the Swift sidecar.

### Electron
- **Source:** https://github.com/electron/electron
- **License:** MIT
- **Use in freekoko:** desktop app shell (main process, tray, BrowserWindow).

### React + React DOM
- **Source:** https://github.com/facebook/react
- **License:** MIT
- **Copyright:** Meta Platforms, Inc.
- **Use in freekoko:** renderer UI framework.

### Vite + electron-vite
- **Source:** https://github.com/vitejs/vite, https://github.com/alex8088/electron-vite
- **License:** MIT
- **Use in freekoko:** renderer build tool and Electron multi-target build orchestrator.

### Zustand
- **Source:** https://github.com/pmndrs/zustand
- **License:** MIT
- **Use in freekoko:** renderer state management.

### electron-store, electron-log
- **Source:** https://github.com/sindresorhus/electron-store, https://github.com/megahertz/electron-log
- **License:** MIT
- **Use in freekoko:** persisted settings and rolling log files.

## Development-only

These are used during `npm install` / `swift build` but are not distributed inside the shipped `.app`:

- TypeScript, ESLint, Vitest (all MIT)
- electron-builder (MIT)
- @testing-library/* (MIT, if present)

## Upstream repo

freekoko is layered on top of the **keyboardsamurai/kokoro-voice** Swift project (MIT-licensed, Antonio Agudo and contributors). The upstream repo lives at `upstream-kokoro/` as a vendored copy and supplies the `KokoroEngine` actor, voice catalog, and supporting types that the sidecar imports directly. Modifications to upstream code for freekoko's needs are documented in `freekoko-sidecar/NOTES.md`.

---

If you redistribute freekoko or a modified build, retain this file alongside the `LICENSE`. If you embed only the Swift sidecar or only the Electron app as part of another product, include the attributions relevant to that subset.

## Apache License 2.0

Applies to the components above that are listed under the Apache License 2.0.

```text
                                 Apache License
                           Version 2.0, January 2004
                        http://www.apache.org/licenses/

   TERMS AND CONDITIONS FOR USE, REPRODUCTION, AND DISTRIBUTION

   1. Definitions.

      "License" shall mean the terms and conditions for use, reproduction,
      and distribution as defined by Sections 1 through 9 of this document.

      "Licensor" shall mean the copyright owner or entity authorized by
      the copyright owner that is granting the License.

      "Legal Entity" shall mean the union of the acting entity and all
      other entities that control, are controlled by, or are under common
      control with that entity. For the purposes of this definition,
      "control" means (i) the power, direct or indirect, to cause the
      direction or management of such entity, whether by contract or
      otherwise, or (ii) ownership of fifty percent (50%) or more of the
      outstanding shares, or (iii) beneficial ownership of such entity.

      "You" (or "Your") shall mean an individual or Legal Entity
      exercising permissions granted by this License.

      "Source" form shall mean the preferred form for making modifications,
      including but not limited to software source code, documentation
      source, and configuration files.

      "Object" form shall mean any form resulting from mechanical
      transformation or translation of a Source form, including but
      not limited to compiled object code, generated documentation,
      and conversions to other media types.

      "Work" shall mean the work of authorship, whether in Source or
      Object form, made available under the License, as indicated by a
      copyright notice that is included in or attached to the work
      (an example is provided in the Appendix below).

      "Derivative Works" shall mean any work, whether in Source or Object
      form, that is based on (or derived from) the Work and for which the
      editorial revisions, annotations, elaborations, or other modifications
      represent, as a whole, an original work of authorship. For the purposes
      of this License, Derivative Works shall not include works that remain
      separable from, or merely link (or bind by name) to the interfaces of,
      the Work and Derivative Works thereof.

      "Contribution" shall mean any work of authorship, including
      the original version of the Work and any modifications or additions
      to that Work or Derivative Works thereof, that is intentionally
      submitted to Licensor for inclusion in the Work by the copyright owner
      or by an individual or Legal Entity authorized to submit on behalf of
      the copyright owner. For the purposes of this definition, "submitted"
      means any form of electronic, verbal, or written communication sent
      to the Licensor or its representatives, including but not limited to
      communication on electronic mailing lists, source code control systems,
      and issue tracking systems that are managed by, or on behalf of, the
      Licensor for the purpose of discussing and improving the Work, but
      excluding communication that is conspicuously marked or otherwise
      designated in writing by the copyright owner as "Not a Contribution."

      "Contributor" shall mean Licensor and any individual or Legal Entity
      on behalf of whom a Contribution has been received by Licensor and
      subsequently incorporated within the Work.

   2. Grant of Copyright License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      copyright license to reproduce, prepare Derivative Works of,
      publicly display, publicly perform, sublicense, and distribute the
      Work and such Derivative Works in Source or Object form.

   3. Grant of Patent License. Subject to the terms and conditions of
      this License, each Contributor hereby grants to You a perpetual,
      worldwide, non-exclusive, no-charge, royalty-free, irrevocable
      (except as stated in this section) patent license to make, have made,
      use, offer to sell, sell, import, and otherwise transfer the Work,
      where such license applies only to those patent claims licensable
      by such Contributor that are necessarily infringed by their
      Contribution(s) alone or by combination of their Contribution(s)
      with the Work to which such Contribution(s) was submitted. If You
      institute patent litigation against any entity (including a
      cross-claim or counterclaim in a lawsuit) alleging that the Work
      or a Contribution incorporated within the Work constitutes direct
      or contributory patent infringement, then any patent licenses
      granted to You under this License for that Work shall terminate
      as of the date such litigation is filed.

   4. Redistribution. You may reproduce and distribute copies of the
      Work or Derivative Works thereof in any medium, with or without
      modifications, and in Source or Object form, provided that You
      meet the following conditions:

      (a) You must give any other recipients of the Work or
          Derivative Works a copy of this License; and

      (b) You must cause any modified files to carry prominent notices
          stating that You changed the files; and

      (c) You must retain, in the Source form of any Derivative Works
          that You distribute, all copyright, patent, trademark, and
          attribution notices from the Source form of the Work,
          excluding those notices that do not pertain to any part of
          the Derivative Works; and

      (d) If the Work includes a "NOTICE" text file as part of its
          distribution, then any Derivative Works that You distribute must
          include a readable copy of the attribution notices contained
          within such NOTICE file, excluding those notices that do not
          pertain to any part of the Derivative Works, in at least one
          of the following places: within a NOTICE text file distributed
          as part of the Derivative Works; within the Source form or
          documentation, if provided along with the Derivative Works; or,
          within a display generated by the Derivative Works, if and
          wherever such third-party notices normally appear. The contents
          of the NOTICE file are for informational purposes only and
          do not modify the License. You may add Your own attribution
          notices within Derivative Works that You distribute, alongside
          or as an addendum to the NOTICE text from the Work, provided
          that such additional attribution notices cannot be construed
          as modifying the License.

      You may add Your own copyright statement to Your modifications and
      may provide additional or different license terms and conditions
      for use, reproduction, or distribution of Your modifications, or
      for any such Derivative Works as a whole, provided Your use,
      reproduction, and distribution of the Work otherwise complies with
      the conditions stated in this License.

   5. Submission of Contributions. Unless You explicitly state otherwise,
      any Contribution intentionally submitted for inclusion in the Work
      by You to the Licensor shall be under the terms and conditions of
      this License, without any additional terms or conditions.
      Notwithstanding the above, nothing herein shall supersede or modify
      the terms of any separate license agreement you may have executed
      with Licensor regarding such Contributions.

   6. Trademarks. This License does not grant permission to use the trade
      names, trademarks, service marks, or product names of the Licensor,
      except as required for reasonable and customary use in describing the
      origin of the Work and reproducing the content of the NOTICE file.

   7. Disclaimer of Warranty. Unless required by applicable law or
      agreed to in writing, Licensor provides the Work (and each
      Contributor provides its Contributions) on an "AS IS" BASIS,
      WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or
      implied, including, without limitation, any warranties or conditions
      of TITLE, NON-INFRINGEMENT, MERCHANTABILITY, or FITNESS FOR A
      PARTICULAR PURPOSE. You are solely responsible for determining the
      appropriateness of using or redistributing the Work and assume any
      risks associated with Your exercise of permissions under this License.

   8. Limitation of Liability. In no event and under no legal theory,
      whether in tort (including negligence), contract, or otherwise,
      unless required by applicable law (such as deliberate and grossly
      negligent acts) or agreed to in writing, shall any Contributor be
      liable to You for damages, including any direct, indirect, special,
      incidental, or consequential damages of any character arising as a
      result of this License or out of the use or inability to use the
      Work (including but not limited to damages for loss of goodwill,
      work stoppage, computer failure or malfunction, or any and all
      other commercial damages or losses), even if such Contributor
      has been advised of the possibility of such damages.

   9. Accepting Warranty or Additional Liability. While redistributing
      the Work or Derivative Works thereof, You may choose to offer,
      and charge a fee for, acceptance of support, warranty, indemnity,
      or other liability obligations and/or rights consistent with this
      License. However, in accepting such obligations, You may act only
      on Your own behalf and on Your sole responsibility, not on behalf
      of any other Contributor, and only if You agree to indemnify,
      defend, and hold each Contributor harmless for any liability
      incurred by, or claims asserted against, such Contributor by reason
      of your accepting any such warranty or additional liability.

   END OF TERMS AND CONDITIONS

   APPENDIX: How to apply the Apache License to your work.

      To apply the Apache License to your work, attach the following
      boilerplate notice, with the fields enclosed by brackets "[]"
      replaced with your own identifying information. (Don't include
      the brackets!)  The text should be enclosed in the appropriate
      comment syntax for the file format. We also recommend that a
      file or class name and description of purpose be included on the
      same "printed page" as the copyright notice for easier
      identification within third-party archives.

   Copyright [yyyy] [name of copyright owner]

   Licensed under the Apache License, Version 2.0 (the "License");
   you may not use this file except in compliance with the License.
   You may obtain a copy of the License at

       http://www.apache.org/licenses/LICENSE-2.0

   Unless required by applicable law or agreed to in writing, software
   distributed under the License is distributed on an "AS IS" BASIS,
   WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
   See the License for the specific language governing permissions and
   limitations under the License.
```
