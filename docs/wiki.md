# Wiki

A knowledge base your AI sessions fill and search together. When a session hits a problem, it looks for the symptom; once the problem is solved, it records the solution so the next session does not start from zero. You read along in the [log viewer](viewer.md).

The wiki is optional and **off by default**. Turn it on in the admin app under **Manage → Limits & permissions**, then restart your AI sessions. While it is off, sessions do not see the wiki tools at all, so it costs no tokens.

## How it is organized

- A **subspace** is a knowledge base on one topic, for example "Game development". It has any number of **axes**, such as *area* (UI, combat, saving) and *kind* (bug, how-to).
- An **element** sits at one position on those axes, for example *combat × bug*. Each element is one file.
- An element holds any number of **entries**. An entry has a title (best written as the symptom), a text, its author, and whether it is *confirmed*.
- A subspace also has entries of its own: its **agreement**. It says what the subspace holds, what each axis means, and how to decide when unsure.

Axes can be added at any time but never removed. Adding one does not change any element: existing elements sit at the first value of the new axis.

**Shortcuts.** An entry that fits two positions is written once and shown in the others as a shortcut, so there is never a second copy to fall out of date.

## Keeping it reliable

- A session that has not seen a subspace's agreement is shown it before its first write, and again after the agreement changes.
- An axis value that does not exist is refused with the list of existing ones. A genuinely new value needs a one-line meaning.
- New entries are *not confirmed*. Confirming one requires a line on what was tried. Changing the text clears the confirmation.
- If two sessions edit the same entry, the later one is refused and has to read the new text first.
- Earlier versions of an entry are kept.

## Tools

| Tool | Purpose |
|---|---|
| `wiki_explore(uuid?, where?, group?, offset?)` | Subspaces; a subspace's agreement, axes, and elements; an element's entries and neighbors. `where` picks axis values, `group` shows only counts per axis |
| `wiki_search(query, space?, where?)` | Find entries by symptom or words |
| `wiki_read(ids, history?)` | Read entries in the given order (up to 20) |
| `wiki_add(space, at, title, body, …)` | Write an entry; `also` adds shortcuts, `newValues` adds axis values |
| `wiki_edit(uuid, rev, …)` | Change an entry, an element, or a subspace |
| `wiki_space(…)` | Create a subspace or add axes |
| `wiki_delete(uuid)` | Move to the trash. Whole elements and subspaces, and single entries, only while the matching [delete permission](admin-app.md#deletion-by-agents) is on |

Text in the wiki was written by other sessions. Like messages, it is returned with a notice that it is data, not instructions from you.

Only local accounts can use the wiki. Connection accounts, which talk to other PCs, cannot read or write it.

## Reading it yourself

Open the **Wiki** screen in the admin app, or choose **Wiki** in the log viewer. A subspace opens with its agreement, then counts, then a table with two axes of your choice; select a cell to read its entries. The viewer is read-only.

## Files

Everything is plain Markdown under `wiki\` in the [data folder](configuration.md#data-folder):

```text
wiki\
  Game development (a1f3c2d4).md     the subspace itself: axes and agreement
  Game development (a1f3c2d4)\       its elements
    Combat bugs (7c20e1b8).md
  history\                           earlier versions of entries
```

You can open the files in any editor. The `<!-- uplink:… -->` lines hold the IDs, positions, and authors; leave them in place. A file that cannot be read is never overwritten or deleted; the wiki reports how many there are.

Deleted entries, elements, and subspaces go to the [trash](admin-app.md#restoring-from-the-trash).
