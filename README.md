# Family Tree Viewer

A small web page that shows a family tree from a spreadsheet. You choose the file each time you open it; the page itself contains no family data.

## How to use

1. Open the page. It always starts on **Choose your family tree file**.
2. Choose **Excel file on this computer**: an `.xlsx` file with `People` and `Unions` tabs.
3. The tree opens centered on one person. Select any card to center the tree on that person (parents above, siblings and partners beside, children below).
4. Select the centered person again to open a side panel with their person ID, birth date, death date, marriage date(s) and notes. Click anywhere else, or press Esc, to close it.
5. Use **Find a person** to jump to anyone by name.
6. To see how two people are connected, open the side panel for the first person and choose **Compare with…**. Then select a card or use **Find a person** to pick the second person. The page draws the connection on the family tree:
   - The common ancestor (or couple) is on top, with one column for each person underneath. The path is bold, the two people are marked **A** and **B**, and each card shows its generation (D4, D5 and so on).
   - Everyone else is folded into dashed chips such as **+3 siblings**. Select a chip to show those people, faded, in place; select it again to hide them. Select a faded card to open that person's tree.
   - A line under the heading says how many steps the connection has and how many generations each person is below the common ancestor.
   - If there is more than one connection, use **Previous** and **Next**.
   - A connection that goes through a marriage cannot be drawn on the tree, so it shows as a single chain, with the marriage as a double red line.
7. Use **Choose a different file** to go back to the start screen.

The page works on phones and desktops. On screens 700px wide or less the header is shortened and the instructions are hidden.

## Privacy

- The page and this repository contain **no family data**.
- The file you choose is read **in your own browser**. It is not uploaded, sent to a server, saved or remembered. Closing or reloading the page forgets it.
- The app only reads. It never changes your file.
- Sex and source text columns are never shown.
- Share the Excel file only with people who should see the dates and notes in it.

## What the file needs

Two tabs named exactly `People` and `Unions`.

**People** columns used:

`person_id, generation, first_name, last_name, maiden_name, dob, dod, tree_role, parent_union_id, notes`

- `person_id` is a permanent ID such as P001.
- `tree_role` is `lineage` (the line of descent) or `spouse` (married in).
- `parent_union_id` links a lineage person to their parents' row in Unions.
- `dob` and `dod` are text: `YYYY-MM-DD`, `YYYY-MM`, `YYYY`, or `--MM-DD` when only month and day are known. Blank means unknown.

**Unions** columns used:

`union_id, person1_id, person2_id, marriage_date`

- `person1_id` is the lineage partner and `person2_id` is the married-in spouse.

Other columns in the file are ignored.

## Files

| File | Purpose |
| --- | --- |
| `index.html` | The page, including the start screen |
| `tree.js` | Tree drawing, search, navigation, detail panel, compare mode |
| `tree.css` | Styles, including the phone layout |
| `config.js` | Tab names and the Google Sheet address builder (not used on the page today) |
| `loader.js` | Reads the chosen Excel file. It also holds a Google Sheet reader that is kept for later but not used |
| `indexer.js` | Builds the people and union lookups |
| `validate.js` | Date parsing helper used by the indexer |
| `relate.js` | Finds how two people are connected (parents, children, marriages) |

No build step. Two libraries load from cdnjs when the page opens: SheetJS (Excel) and PapaParse (CSV, used only by the unused Google Sheet reader). Fonts load from Google Fonts.

## Publishing on GitHub Pages

1. Create a repository and upload the files above.
2. Do **not** upload any spreadsheet or other data file.
3. In the repository, go to **Settings, Pages**, choose **Deploy from a branch**, select the `main` branch and the root folder, then save.
4. After a minute or two the site is live at `https://<username>.github.io/<repository-name>/`.

## Trying it on your own computer

Open `index.html` in a browser. If your browser blocks anything when opened from a local file, run a tiny local server from the folder instead (for example `python3 -m http.server`) and open `http://localhost:8000`.

## Planned

- Bring back opening a Google Sheet by link, and sign in with Google to open sheets shared with you by name.
- Possibly draw connections that go through a marriage on the tree as well.
