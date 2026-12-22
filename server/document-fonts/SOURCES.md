# Font sources for zeroOS 217 PDF fallback font (fetched 2026-12-17 on the Grok box)

All files are SIL Open Font License 1.1 (name ID 13 and OFL.txt checked).
Static paths like google/fonts ofl/<family>/static/... no longer exist: google/fonts now ships only variable fonts for Noto Sans, Noto Emoji and Noto Sans JP/SC/KR/TC, and its git history never had static CJK/Emoji TTFs. Official static TTFs were taken from the sources below. No unofficial mirror was used.

| File | Source | Version / commit |
|---|---|---|
| NotoSans-Regular.ttf | https://github.com/notofonts/latin-greek-cyrillic/releases/download/NotoSans-v2.015/NotoSans-v2.015.zip (member NotoSans/hinted/ttf/NotoSans-Regular.ttf; zip sha256 0c34df072a3fa7efbb7cbf34950e1f971a4447cffe365d3a359e2d4089b958f5) | Release NotoSans-v2.015, commit c4a321e123e4d4ff315f57f4e0adf294fe3a95be |
| NotoSansMath-Regular.ttf | https://github.com/google/fonts/blob/731277002495d04cd9790f1ae3eddd88ec55a887/ofl/notosansmath/NotoSansMath-Regular.ttf (raw: https://raw.githubusercontent.com/google/fonts/731277002495d04cd9790f1ae3eddd88ec55a887/ofl/notosansmath/NotoSansMath-Regular.ttf) | google/fonts main 731277002495d04cd9790f1ae3eddd88ec55a887; file last changed in dbd1ab6e65dc59bcda3ca8de9fd372f58f98e0af; font Version 3.000 |
| NotoEmoji-Regular.ttf | Google Fonts official static instance, listed by https://fonts.google.com/download/list?family=Noto%20Emoji as static/NotoEmoji-Regular.ttf: https://fonts.gstatic.com/s/notoemoji/v65/bMrnmSyK7YY-MEu6aWjPDs-ar6uWaGWuob-r0jwvS-FGJCMY.ttf | Google Fonts notoemoji v65; font Version 3.006 |
| NotoSansJP-Regular.ttf | Google Fonts official static instance, listed by https://fonts.google.com/download/list?family=Noto%20Sans%20JP as static/NotoSansJP-Regular.ttf: https://fonts.gstatic.com/s/notosansjp/v57/-F6jfjtqLzI2JPCgQBnw7HFyzSD-AsregP8VFBEj75vY0rw-oME.ttf | Google Fonts notosansjp v57; font Version 2.004-H2 |
| NotoSansSC-Regular.ttf | Google Fonts official static instance, listed by https://fonts.google.com/download/list?family=Noto%20Sans%20SC as static/NotoSansSC-Regular.ttf: https://fonts.gstatic.com/s/notosanssc/v41/k3kCo84MPvpLmixcA63oeAL7Iqp5IZJF9bmaG9_FnYxNbPzS5HE.ttf | Google Fonts notosanssc v41; font Version 2.004-H2 |
| NotoSansKR-Regular.ttf | Google Fonts official static instance, listed by https://fonts.google.com/download/list?family=Noto%20Sans%20KR as static/NotoSansKR-Regular.ttf: https://fonts.gstatic.com/s/notosanskr/v40/PbyxFmXiEBPT4ITbgNA5Cgms3VYcOA-vvnIzzuoyeLTq8H4hfeE.ttf | Google Fonts notosanskr v40; font Version 2.004-H2 |
| NotoSansTC-Regular.ttf | Google Fonts official static instance, listed by https://fonts.google.com/download/list?family=Noto%20Sans%20TC as static/NotoSansTC-Regular.ttf: https://fonts.gstatic.com/s/notosanstc/v40/-nFuOG829Oofr2wohFbTp9ifNAn722rq0MXz76Cy_CpOtma3uNQ.ttf | Google Fonts notosanstc v40; font Version 2.004-H2 |
| OFL-NotoSans.txt | https://raw.githubusercontent.com/google/fonts/731277002495d04cd9790f1ae3eddd88ec55a887/ofl/notosans/OFL.txt | last changed c92b209a838649c205a1565b5f28c1973e049659 |
| OFL-NotoSansMath.txt | https://raw.githubusercontent.com/google/fonts/731277002495d04cd9790f1ae3eddd88ec55a887/ofl/notosansmath/OFL.txt | last changed 5550c02f35bc4563ba213a221be017fdada4039e |
| OFL-NotoEmoji.txt | https://raw.githubusercontent.com/google/fonts/731277002495d04cd9790f1ae3eddd88ec55a887/ofl/notoemoji/OFL.txt | last changed a73b9ab0a5df191bcfed817159a903911ea7958a |
| OFL-NotoSansJP.txt | https://raw.githubusercontent.com/google/fonts/731277002495d04cd9790f1ae3eddd88ec55a887/ofl/notosansjp/OFL.txt | last changed 295d98a7a0c17c68f1341eaeea354e7960ea70d3 |
| OFL-NotoSansSC.txt | https://raw.githubusercontent.com/google/fonts/731277002495d04cd9790f1ae3eddd88ec55a887/ofl/notosanssc/OFL.txt | last changed 2894aab31764f10f29c421bdfd2340d3b382d384 |
| OFL-NotoSansKR.txt | https://raw.githubusercontent.com/google/fonts/731277002495d04cd9790f1ae3eddd88ec55a887/ofl/notosanskr/OFL.txt | last changed 4efc2774c63917927efe769ca845def6bd6debae |
| OFL-NotoSansTC.txt | https://raw.githubusercontent.com/google/fonts/731277002495d04cd9790f1ae3eddd88ec55a887/ofl/notosanstc/OFL.txt | last changed b950a7257470b900078f2bf3223823a8602de7e1 |

Note: the google/fonts copy of NotoSansMath-Regular.ttf differs byte-for-byte from the fonts.gstatic.com copy (cmap identical); the google/fonts repo copy is the one delivered.
Note: NotoSans-Regular.ttf (v2.015, all hinted/unhinted/full variants, and the Google Fonts static instance) does NOT contain U+2163 ROMAN NUMERAL FOUR; NotoSansJP-Regular.ttf does.

## SHA-256 checksums of the bundled TrueType fonts

These checksums match `SHA256SUMS` in this directory, which the PDF renderer checks every time it loads a bundled font. The 7 Noto checksums also match the verified delivery checksums.

```
76d04c18ea243f426b7de1f3ad208e927008f961dc5945e5aad352d0dfde8ee8  LiberationSans-Regular.ttf
788abee4c806d660e8aee46689dd8540cd4bb98da03dcc9d171ce3efd99a9173  LiberationSans-Bold.ttf
478c558ea716033cd60c03438f628dfa75694dcf6b5f6d505a2f05fd2b4f3823  NotoSans-Regular.ttf
3f495fe933c06786e4d5f6d86b8ee70b6753a68ee3b9d87528726de0f6e2c47d  NotoSansMath-Regular.ttf
24aaa2a20c9c06ffe9bf04284bfd1f14376a329d10122f902abe2770817eb504  NotoEmoji-Regular.ttf
6255ea4692e97ef27330304fb96fd650f9111f868cd585fcf2802d42823930e5  NotoSansJP-Regular.ttf
d45f67f0a7c0ca3f256950777ce6a61cc7ce5f9696d02900cbbaac25f8aa7d16  NotoSansSC-Regular.ttf
add35d53f70727657b4509531677c4e3712b67df3d54661efdee5d3a0c16d954  NotoSansTC-Regular.ttf
b4a747e78805bc25b610dcfc3003cb5fb2e2ec034763774b24216ed15889eef4  NotoSansKR-Regular.ttf
```
