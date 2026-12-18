---
id: editing.first-edits
title: Make your first edits
summary: Change words and pictures, move sections and reorder lists by hand, without the assistant.
aliases:
  - edit without AI
  - edit a template
  - manual editing
---

You can change a page by hand: click it on the canvas, then use the toolbar that appears or the **Inspector**, the panel on the right. If that panel is hidden, choose **Inspect** on the toolbar.

## Edit page content {#edit-text}

To **edit the text** on a page, double-click the words and type. You can keep or cancel the change.

- **Keep the change:** choose **Done** or click somewhere else. Cmd+Enter (Ctrl+Enter on Windows and Linux) works too, and so does Enter in unformatted text.
- **Cancel:** press Escape while the caret is in the text. The old words come back.

You can also click the words to select them and type in the **Inspector**, the panel on the right, under **Content** or **Text**. The change is saved when you click or Tab out of the field. Escape, pressed before you leave, puts the saved words back.

To take back a change you already kept, choose **Undo** (Cmd+Z, or Ctrl+Z).
If the words will not open for typing, they may [come from an entry](help:editing.first-edits#named-entry).

## Change prices or update pricing on a page {#prices}

To change the price in a list of packages, select the section and open **Content** in the **Inspector**. Find the package in the list and edit its price. If the price is part of a sentence, [edit the text](help:editing.first-edits#edit-text). When the price comes from a collection, [change the entry](help:editing.first-edits#named-entry) and check every page that shows it.

Changing the words on the page leaves the amount charged at checkout alone. Check the price with [Shopify or your payment provider](help:editing.shop) before publishing.

## Replace a picture {#replace-picture}

To replace a photo or illustration in a section such as the Split hero, use its **Image** field.

1. Select the section in **Layers** and look in the **Inspector** under **Content** for **Image**. You can also double-click the picture on the page.
2. Choose **Change…** for an existing picture or **Choose image…** for an empty field.
3. Pick a picture or choose **Import…** to add a file from your computer.

If the picture belongs to a list, use **Show in** or **Open** followed by the list name to find its item. You can also open the list under the section's **Content** and select the item there. Change the picture in that item's **Image** field.

If the panel is hidden, choose **Inspect** on the toolbar. If there is no picture field, choose the section's name beside **Part of** and look under its **Content**, or pick another part from **Parts**. For a picture behind other things, select the section or part that has it, then open its **Picture** layer under **Style**, in **Background layers**.

If the panel says **From** and an entry's name, the picture [comes from an entry](help:editing.first-edits#named-entry).

## Move a section {#move-section}

This moves a whole band of the page, such as a gallery with its heading, above or below another.

1. Click the section on the page. If that selects something inside it, open **Layers** on the left and select the section's row.
2. Choose **Move up** or **Move down** on the toolbar or in its **More actions** menu, or drag the handle at the start of the toolbar.

You can also drag the section's row in **Layers**. To change the order of cards, questions or photos inside one section, [reorder its list](help:editing.first-edits#reorder-list) instead.

## Reorder items in a list {#reorder-list}

This changes the order of things inside one section, such as cards, questions or photos. The section stays where it is.

1. Click an item on the page. If the panel on the right is hidden, choose **Inspect**.
2. In the **Inspector**, the panel on the right, choose the button that starts **Show in** and ends **list**. With the whole section selected, open the list under **Content**.
3. Drag an item's row, or use its move buttons, such as **Move card up**. In a grid of photos, drag a tile, or select it and use **Move earlier** or **Move later**.

The **Previous item** and **Next item** arrows on the page only select another item. A list filled from a collection has no rows to drag: its order is set by the list's own settings under **Content**.

## Words or pictures from an entry {#named-entry}

Some cards and rows show an entry: one record kept in a collection, such as a post, a product or a person. Click its words or picture, and click again if the whole section is selected. In the **Inspector**, the panel on the right (choose **Inspect** if it is hidden), a note under **Entry**, or under **Content** for a list of posts, starts **From** and names the entry and its collection.

To change those words or that picture, choose **Edit** followed by the entry's name. Every list that shows the entry changes with it.

If the button says **View** instead, the collection is synced from another source. Make the change at that source.

## Insert a section or add a component to a page {#insert}

Hover over a section on the canvas. Choose **+** at its top or bottom to add a section above or below it. Search and choose a design that fits there. A **+** inside a container adds something inside it instead.

You can also open **Insert** on the left, search for a section and drag it to a gap on the page. Look here for sections from the current theme even if no page uses them yet. For example, search for video to see what the theme offers.

## Add another item to a list or remove one {#items}

Select the whole section, using **Layers** if needed. In the **Inspector**, open the named list under **Content**. Use the **Add** button named for the item, then expand its row and fill in its fields. To remove one, open its row and choose **Remove** for that item. If a button is unavailable, check for a limit on how many items that list can have.

If a collection fills the list, [check its source](help:editing.collections#list). Removing a record from the collection can affect other pages that use it.

## Find and replace text across the site {#replace-words}

Open **Edit** and choose **Find and Replace…**. You can also press Cmd+Shift+F on Mac or Ctrl+Shift+F on Windows or Linux. Enter the words under **Find**. Use **Match case** or **Whole word** to narrow down the results.

Choose **Replace…** if needed. Enter the new text under **Replace with** and check which matches are selected. When changing a phone number, check **Link address** as well as the visible text so the link calls the right number. Review the previews, then choose **Replace** with the number of selected changes. Search for the old words again to check what remains.

## Create a reusable component and make one placement unique {#component}

Right-click a section or group on the canvas or in **Layers**. When **Create component…** is offered, enter a **Component name** and choose **Create component**. The selection becomes the first placement. Read what the dialog says will be shared, especially for a theme section that already has text or list items.

Use **Edit everywhere** to change the shared design. Choose **Make unique…** to separate one placement before changing its design independently.

## Review alt text or mark a decorative image {#alt}

Open **Assets**, then **Review alt text** and **No alt text**. Use **Show on page** to see what a picture conveys in that spot. Choose **Edit**, describe what the reader needs from the picture and choose **Save and next** or **Save**.

For a picture that adds no information, open its picture field in the **Inspector** and choose **Decorative image**. This hides the **Alt text** field. If the picture is the only label for a link, describe the destination instead.

## Add an FAQ section with questions that open and close {#faq}

Open **Insert** and search for **FAQ**. The Foundation FAQ component works like an accordion. Select the section and open **Content** in the **Inspector**. Under **Items**, expand a row and put the question in **Heading** and the answer in **Content**. Replace or remove the sample questions. Choose **Add item** for another, up to 30 in this design.

In Preview, choose each question to check its answer. The answers start closed. This design has no setting to start with one open. **Include in FAQ structured data** controls information for search engines.
