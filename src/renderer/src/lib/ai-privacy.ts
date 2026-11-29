/**
 * What the assistant is given of an image, said in the same words by Settings and Chat. An attachment sends its name
 * and ID; searching the library also gives text such as its alt suggestion and description (`assetSummary`,
 * agent/tools.ts), so the list is not a closed one.
 */
export const AI_IMAGE_PRIVACY = 'Image files and screenshots are not uploaded. Library images are referred to by ID, with text such as name, alt text and description.';

/**
 * What the assistant is given of a text file attached to a message as source copy (#1925), said in the same words by
 * Settings and Chat: its name and text, sent with the message like its own words.
 */
export const AI_TEXT_FILE_PRIVACY = 'Text files you attach are sent with your message, like its text.';
