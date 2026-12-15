---
id: editing.pages
title: Add a new page and link to it
summary: Create a page, change its address, update the header menu or keep a draft hidden from visitors.
aliases:
  - new page
  - page URL
  - page route
  - nested pages
  - site navigation
---

Open **Pages** on the left and choose **Add page**. For a page that belongs under another, choose its parent under **Inside**. Check the address and menu links before you add it. To give every post or product the same page layout, [use a collection](help:editing.collections#create).

## Create a new page from the Pages list {#new}

1. Open the **Pages** list and choose **Add page**. If you're in **Content** mode, leave it first.
2. Enter a **Page title** and check **Address**, the route visitors use to reach it. Leave **Inside** at **Top level** or choose a parent page when available.
3. Under **Starts with**, choose **Blank** or a layout.
4. Check **Add to header menu** and **Add to footer links**. A top-level page gets both by default when the lists are available and have room. A nested page starts without links and only offers a header link where supported.
5. Choose **Add page**. To work on it in private, clear the menu boxes before adding it and [make it a draft](help:editing.pages#draft) before you publish the site.

## Change a page address {#address}

In **Pages**, open **Page options** for that page. Choose **Page settings**, then **Page** in the **Inspector**. Change **Address** and press Enter or leave the field. A name alone keeps the page in its current folder. A full path can move it elsewhere. Changing a parent's address also moves the pages inside it. Home stays at `/`.

## Change header menu links and navigation order {#menu}

For a published page, open **Pages**, then its **Page options**. Choose **Add to header menu** or **Remove from header menu** where available. This changes the header in that language. The page address and footer links stay the same.

To edit the whole header menu, choose **Pages options** at the top of **Pages**, then **Edit header menu…**. Under **Order**, choose **Own order** to drag links or move them with the buttons. **Follow page order** keeps eligible links in page order within their groups. Other links keep their places.

## Keep a draft page hidden from visitors {#draft}

In **Pages**, open **Page options** beside a page other than Home and choose **Make draft**. The next website export leaves the page out. Existing links stay in place. Remove visible links to the draft before publishing or they can block the export.

When the page is ready, choose **Publish page** in **Page options** and add any menu links you need. Both hiding and restoring a page on the live website require [publishing the site again](help:editing.publishing#publish).

## Protect a page with a password {#password}

To limit access to one page of a public website, open **Page options**, then **Page settings**. In **Page** turn on **Require a password**. Open **Site settings**, then **Site visibility**. For a public site with just this page protected, leave **Who can see the site** set to **Public**. Under **Password protected pages**, enter the **Password** and choose **Set password**. If you see **Change**, check with the site owner first. All protected pages and collections share that password. For a whole collection, use **Require a password** under **Pages** in **Collection settings**.

Check where you will publish before adding private information. A **Node.js server** export checks the password. For a static website, Studio supports this check when publishing to **Cloudflare Pages** or exporting with the password check for Cloudflare Pages and uploading there. Ordinary static files leave the page open to anyone with the address. Test the published page in a private window before sharing it.

## Change a search title and description or hide a page from search engines {#search}

Choose **SEO** on the left and open the page's row. Under **Search result**, change **Search title** and **Description** to describe that page. Search engines choose what to display and can use different words.

Under **Search visibility**, **Hide from search engines** asks search engines to leave the page out. **Hide from site search** applies to searches on your own site. A public page stays accessible by its address. For private work, [make it a draft](help:editing.pages#draft) or [check the password options](help:editing.pages#password).
