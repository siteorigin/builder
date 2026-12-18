---
id: editing.offline-editor
title: Use the offline editor
summary: Download a local model and make small changes to an existing site without a connection.
aliases:
  - work offline
  - on-device assistant
  - Qwen3.5
  - Qwen3.5 2B
  - Qwen3.5 4B
  - Qwen3.5 0.8B
  - Studio One
  - without Wi-Fi
---

The **Offline editor** runs on your computer. **SiteOrigin Studio One** is a family of Qwen3.5 models fine-tuned for editing websites. Try it on a heading, a paragraph or a button. Open your project and try a change while you still have a connection so you know the project and its preview are ready.

## Download a local model and start a new chat {#download}

1. With AI features enabled, open **Offline editor** on the Welcome screen or go to **App settings**, then **Downloads**. Preview access is required for model downloads and updates.
2. Choose **Studio One 2B** for everyday edits, **Studio One 0.8B** if you have less memory or **Studio One 4B** if you have room for a larger model. You can install more than one size. Studio uses your computer’s total memory and the amount available now to recommend a size. If memory is low, close other apps and check again. The download size tells you how much storage the files need.
3. Choose **Download**. You can **Pause** and **Resume** a download. Wait for Studio to check the files.
4. Choose **Use for new chats**. In the editor, start a [new chat](help:history.versions#new-chat) and check that **Studio One** is selected. Hover over the model name to see the size. An existing chat can still use a different model.

After you restart Studio, the model loads on your first request. Studio frees memory after a few minutes without a request, or sooner if memory is low. Choose **Free memory** to do this yourself. Your chosen model stays downloaded and loads again when you next use it.

You can use a downloaded model offline. Downloading a new theme, publishing to a host and using online services still need a connection.

## Choose a memory target and model precision {#memory}

In **Settings**, open **Advanced model options** under **Offline editor**. Leave the settings on automatic to start with Studio’s recommendation.

- **Memory target** guides the recommendation and automatic working memory. Choose a target in GB to leave room for other apps. The estimate covers the model and its helper. Your project and Studio need additional memory. Actual use can be higher.
- **Model precision** sets how much space the model weights take. Try 6-bit first. Fewer bits usually save memory and disk space but can reduce accuracy. The options depend on your computer and model size. Changing this menu previews a download. Choose **Download**, then **Use for new chats** to switch. You can keep the previous version.
- **Working memory** controls how much of a request Studio processes at once. **Compact** uses smaller chunks and frees idle memory sooner. **Balanced** works well for most projects. **Fast** uses larger chunks and may speed up long requests when memory is available. A manual choice takes priority over your target. Changing the working buffers restarts a loaded model without downloading it again.

Studio keeps your chosen model when the recommendation changes. Use **Free memory** if another app needs the space.

## Turn off local thinking for faster replies {#thinking}

**Thinking** is on by default. A downloaded model can spend extra time working out what to do before it replies. To try a faster reply, turn off **Thinking** in the chat box before sending your request. Studio remembers your choice for all three model sizes.

If you use **Automatic**, the switch is called **Local thinking**. It applies only when Studio chooses a downloaded editor model. Automatic can still choose an online model. To keep an edit on this computer, choose the downloaded model directly and leave **Design advice** off.

## Select the right text and retry a missed edit {#retry}

Select the text on the canvas and ask for one change at a time. Give the exact replacement in quotes. For a change to a whole section, name its page and heading. If Studio asks you to confirm a removal or a move, check the item and position before you agree.

Check the page and the list of changes after each request. If the assistant changed the wrong thing, choose **Undo all** on the result card and check that the original is back. If nothing changed, you can go straight to selecting the intended text. Then ask again, naming the exact item. See [how to undo a change](help:history.versions#undo).

## Keep edits offline or review OpenAI design advice {#advice}

Leave **Design advice** set to **Off** to keep a local edit on this computer. The local editor can run without an OpenAI key. In **Ask** mode it answers questions without requesting design advice.

For a complex design, you can let the editor ask GPT-6.3 Astra for advice if you have a connection and a saved OpenAI key. **Low** allows one question for the edit. **High** allows up to three. The editor may need fewer or none.

Review each proposed question and any project files before approving it. The files can include their full contents. Decline if you want to keep them private. OpenAI charges the account for your saved key. The local editor still makes the changes.

## Repair or remove a downloaded model {#manage}

If the model will not start, try **Reload** when available. If Studio asks you to check the download, reconnect and choose **Repair**. Choose **Update** if Studio needs a newer version.

To free space, use the trash button beside the model and confirm **Remove model**. Studio keeps your projects and chat history. Choose another model or download that model again to continue a chat that used it.
