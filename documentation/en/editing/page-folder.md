---
id: editing.page-folder
title: Build a page from a folder
summary: Attach a folder of Markdown and pictures to a message in the editor.
aliases:
  - page folder
  - attach a folder
  - build a page from Markdown and photos
  - import a page with images
---

Use a separate folder for each page. A folder gives the assistant the copy and pictures for your request. It does not create a page until you ask the assistant to do that work.

## Prepare the Markdown and pictures {#prepare}

1. Save the copy in a Markdown file such as `page.md`. Put the file directly inside the folder you will choose. Studio reads files ending in `.md` or `.markdown` there.
2. Give each picture a descriptive name. Put up to 64 supported pictures beside the Markdown or one level down in a folder named `images`, `photos`, `pictures` or `media`.
3. Mention the filenames near the text they go with. Include short descriptions if the picture's subject matters. Studio gives the assistant picture names and references to Assets. It does not send the picture files themselves.

Studio skips hidden files and symbolic links. It does not follow links in the Markdown to find more files. Leave private files and pictures for other pages outside the folder.

## Attach the folder to a message {#attach}

1. Open **AI** in the editor and use **Edit** mode.
2. Choose **Attach files**, then **Page folder…**. Choose the folder that holds the Markdown.
3. Review the pictures and attachments. Pictures go into **Assets**. Up to four can appear as separate attachments. For a larger set, **Page pictures.json** lists the files and their references. This list takes one text attachment.
4. Say which page to make or update, where it should go, and whether to leave it as a draft. Mention any wording or order to keep. Send the message when the attachments are right.
5. Check the page, including the links, picture choices and narrow screen layout.

If the folder is too large for the message, separate the material into smaller sections and ask for one section at a time.
