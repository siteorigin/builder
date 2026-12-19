---
id: editing.links
title: Link to a section, a page or another website
summary: Set where a button or menu item goes, jump straight to a heading or send an old address to a new one.
aliases:
  - button destination
  - jump link
  - anchor links
  - URL forwarding
---

Select an editable button or text element and look for **Link** in the **Inspector**. For a menu link, open [the header menu](help:editing.pages#menu) and expand the item to see its **Destination**. Set **Link type** to **Page** for a page on this site or **Web address** for another site. **No link** clears a link where offered.

## Make a link jump to a section or anchor on a page {#section}

To make a header menu item jump straight to a section on the Contact page, for example, open **Pages options**, then **Edit header menu…**. Expand the item in the **Inspector**. Under **Destination**, set **Link type** to **Page**, choose **Contact** and open **Section**. Select the heading you want in place of **Top of page**.

Choosing a section without an ID gives it one automatically. To set your own, select a section that supports it and look in **Advanced** for **Anchor ID**. The page link can target a section even when the section has no ID field under **Content**.

## Link a button to another website with an external URL {#website}

Select the button. Open **Link** in the **Inspector**, choose **Web address** and paste the full address, including `https://`. For a button inside a section, open its link in the section's **Content** fields. Leave the address field to save it. Choose **Open in a new tab** if offered and needed. Check the destination in preview.

## Redirect an old URL after a page address changes {#redirects}

If visitors see a 404 after a move, check which address they used. When you move a page that was published, Studio can automatically keep its previously exported address working if the old address is still free. Check **Site settings** under **Redirects** before adding one yourself. A page you have never exported may have no redirect.

If you paste a full web address, Studio keeps only the path. For example, `https://example.com/about` becomes `/about`. If you changed domains, point the old domain at this site or set up forwarding on the old host. Test the full old address after publishing.

1. Choose **Add redirect** and enter the old path under **Old address**.
2. Under **Sends visitors to**, choose **A page** and pick the **Page**. You can also select an entry, a document or another address.
3. Use **Permanent (301)** for a move or **Temporary (302)** for a temporary destination. A temporary redirect has no automatic end date. A document always uses a temporary redirect.
4. Choose **Add redirect** and try **Test an address**. A redirect to a draft waits until the destination is published. [Publish your changes](help:editing.publishing#publish) to update the live site.

## Link a document from the library for visitors to download {#document}

Select the button or linked text. In the **Inspector**, open **Link** and choose **Document**. Use **Choose a document…** to select a file already in **Assets** or **Import and link…** to add one, such as a PDF.

Leave **Open in the browser instead of downloading** off for a download. With it on, the browser decides how to open the file. Test the link after you publish. If you remove the file from Assets, update the link too.

## Embed content from another website or use custom code {#embed}

For a booking calendar, player or newsletter form, open **Insert** and select Foundation’s **Embed** section. Paste the HTTPS address or the service’s embed code with one iframe into **Embed address**. Set **Embed title** to describe what visitors can use there. Check in Preview that the service allows the content to load inside your site.

Embed takes the address from the HTML and leaves out scripts. For code that belongs in the head of every published page, **Site settings** has **Custom code** and **Head code** with Developer mode enabled. This is a site-wide setting. For a [Shopify store](help:editing.shop), you can link to the store or connect it in Studio.
