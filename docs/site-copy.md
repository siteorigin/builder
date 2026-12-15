# Copy written for someone else's business

Studio writes words for websites that belong to other people: the assistant drafting a page, personalization rewriting
a starter for the owner's business, a theme's sample text. Those words are read by that business's visitors, who came
to find out what it does and whether it's for them. This is the standard they are written to. The editor's own text
that shows or asks for such copy (a suggestion the author can click, Welcome's example site, a font pairing's note) is
read by the author, and follows it too: it never models or asks for copy this page would turn down.

## Who is reading

A visitor to a small business's site: someone choosing an interior designer, comparing WordPress plugins, looking for a
bakery that opens early. They read a heading to learn what the business does, a line under it to learn whether it's
for them, and a button to learn what happens next. A line that would fit any business in the same trade tells them
nothing, however well it reads.

## What a good line does

It says what this business does, for whom or where, using the details the owner gave: a place, a service, a step, a
price, a name, a way of working. Each heading should fit this business and no other.

| The business, as the owner describes it                                                      | A line that could be anyone's       | A line that is theirs                                         |
| -------------------------------------------------------------------------------------------- | ----------------------------------- | ------------------------------------------------------------- |
| An interior designer in Millbrook who models every room in card before it is built           | Beautiful homes designed around you | We model your kitchen in card before anything is built        |
| A WordPress plugin company whose plugin adds contact forms that block spam without a CAPTCHA | Powerful tools for your website     | Contact forms for WordPress that block spam without a CAPTCHA |
| A bakery on Station Road, open from 6 am                                                     | Baked fresh with love every day     | Our Station Road bakery opens at 6 am                         |
| A physiotherapist who treats runners, from small injuries to race preparation                | Helping you feel your best          | Physiotherapy for runners, from small injuries to race day    |

The right-hand lines are plain. Each one works because it carries a fact about the business, and each fact is one the
owner gave: a good line adds nothing the left-hand column doesn't say.

## When the facts are thin

When the owner has said little, write plainly what the business offers ("Interior design for homes in Millbrook"), and
ask for the details that would make it theirs, or leave a labelled placeholder ("[What makes your work different]").
A plain line the owner can improve is better than a polished one that says nothing. Some paths have their own way of
handling a missing fact, and keep it: whole-site personalization leaves a piece as it is when it can't be written
without one, and a Pricing page gets sample prices that Project health asks the owner to replace.

## Words the author supplies

Copy the author pastes or types is the source. It's kept as written, whatever its style: this standard is for words
Studio writes, never a reason to rewrite theirs. The same holds when they ask for a tone ("make it friendlier"): do
what they asked, and keep the facts in.

## A theme's look is not the business

A theme describes its design in words: its type, its spacing, its mood. Those words are about how the site looks.
The copy is about the business, so it comes from the owner's facts, never from the theme's description of itself.

## Where it applies

- The assistant's instructions (`src/agent/orchestrator-prompts.ts`) and personalization (`src/agent/personalize.ts`).
- Suggestions the author can click to ask for a writing change (`src/shared/chatSuggestions.ts`).
- Example copy in the editor itself, such as Welcome's sample site and Site styles' font pairings.
- The judge that decides which recorded runs teach the student models (`src/agent/learning-judge.ts`): a run that
  wrote copy fitting any business, when the request gave it the facts to do better, is a weak result.
- Themes, published from siteorigin/builder-themes: their sample text, component defaults and the guidance they give
  the assistant.

A prompt teaches this the way this page does: by saying what to write and showing an example of it. It never lists
words to avoid, because naming a word to a model draws it toward using it.
