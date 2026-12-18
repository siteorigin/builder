---
id: editing.contact-form
title: Connect a contact form and check delivery
summary: Choose where messages go, add fields and test a form before you publish.
aliases:
  - form submission email
  - messages not sending
  - recipient address
  - phone number
  - thank you page
---

A Foundation **Contact form** needs a service to receive messages. Select the form and open **Content** in the Inspector. Under **Sending**, choose a [Form service](help:editing.contact-form#sending) and enter its connection details. Set the recipient with that service.

An email address displayed on the page gives visitors a way to contact you directly. The form’s **Email** field asks for the visitor’s address. Neither sets the inbox for submissions.

## Choose a form service and set the form endpoint {#sending}

Select the **Contact form** on the page. In the Inspector open **Content**, then **Sending** and **Form service**.

- **Form endpoint (Formspree, Basin, Getform…)**. Create a form with the service and set your recipient email there. Paste the HTTPS address the service provides into **Form endpoint URL**. A blank endpoint leaves the form disconnected. A site running on a Node.js server can also use its own configured API endpoint.
- **Web3Forms**. Get the public access key for the inbox you registered with Web3Forms and enter it in **Web3Forms access key**.
- **Netlify Forms (Netlify hosting only)**. Give each form its own **Form name**. Check that Netlify has form detection enabled and that the form appears there after you deploy. Set up email notifications there if you need them.

[Check delivery](help:editing.contact-form#test) before relying on a form. Publish the updated site to make the new settings available to visitors.

## Add a phone number or make a field required {#fields}

Select the **Contact form** and open **Content**, then **Fields**. Check for **Phone** first. The default Foundation form includes an optional phone field. If it is missing, choose **Add field**, set **Label** to **Phone** and **Type** to **Telephone**. Turn on **Required** only if visitors must provide a number. Try the form in Preview with that field empty to check the result.

## Add a file upload and choose where attachments go {#files}

Select the Foundation **Contact form**. In the Inspector, open **Content**, then **Fields**. Choose **Add field** and set **Type** to **File upload**. Give it a **Label** such as “Floor plan”. To suggest file types in the file picker, enter extensions such as `.pdf,.jpg` in **Accepted files**.

Where do uploaded files go? The form sends each file attachment with the message to the [Form service](help:editing.contact-form#sending) you choose under **Sending**. The built-in form handler can’t accept files. Choose a service and plan that support attachments, or a site API endpoint set up to receive them.

Check the size limit, allowed file types, storage and access with the service or the person who runs your endpoint. The file picker only guides the visitor. The receiving service needs to check each file. [Test delivery](help:editing.contact-form#test) with a small sample file and check that you can open it.

## Test a submission and check missing email {#test}

In **Preview**, an ordinary send is practice. Open **Show form practice** if the panel is folded. Set **Next practice reply** to **Success** or **Error**, then fill in the form and send it to check the response. Practice leaves your inbox empty.

To check delivery, use **Send a real test…** when available. Choose **Form to test** if prompted, check the destination and confirm **Send one real test message**. For Netlify Forms or a form protected by Turnstile, test on the deployed site.

Check for the submission in the form service first. If it arrived there, check the recipient, notification settings and spam folder. If it did not arrive, check the [connection](help:editing.contact-form#sending) and confirm the current version is deployed.

## Change the messages or send visitors to a thank-you page {#messages}

Select the **Contact form** and open **Content**, then **Messages**. Edit **Sent message** and **Error message**. To take visitors to a thank-you page after a successful submission, set **After sending, go to** to a **Page** or **Web address**. To offer a payment link, put a [separate button](help:editing.shop#payment-link) on that page.

## Add a dropdown field with choices {#choices}

Select the Foundation **Contact form**. In **Content**, open **Fields**, choose **Add field** and set **Type** to **Dropdown**. Use **Label** for the question and **Choices** for the answers visitors can select. **Field name** is the name sent to the form service. You can change the label while keeping the name your service expects.

To show all options on the page, choose **Single choice** instead of **Dropdown** in **Type**. Choose **Multiple choice** if visitors can select several answers. [Try the form](help:editing.contact-form#test) before publishing.

## Connect a newsletter signup form to a mailing list provider {#signup}

Choose where the form should appear. In Foundation you have two options.

- For a shared footer, select it. In the **Inspector**, open **Newsletter sign-up**, turn on **Show a sign-up form** and choose **Edit sign-up**. This applies wherever that footer appears. Turning off the form removes its settings.
- On one page, select a Foundation **Section** and open **Slots** in the **Inspector**. Under **Content**, choose **Add…**, search for **Signup form** and select it. A **Split layout** has **Primary** and **Secondary** slots instead.

Open **Sending**, then **Form service**. The options depend on the block and theme. If your provider is listed, use its settings. Otherwise use a [form service](help:editing.contact-form#sending) that can pass new addresses to your mailing list. Confirm the connection with the provider and check for a test subscription there. A successful form message alone cannot confirm that someone joined the list.

## Take a booking request with a form {#booking}

Add a **Contact form** from **Insert**. In the Foundation form, open **Fields** in the **Inspector**. Add a **Date** field for the preferred day and a **Time** field for the preferred time. Keep a way to contact the visitor and [connect the form](help:editing.contact-form#sending).

A request leaves availability for you to check. Say how you will confirm the booking in **Sent message**. For visitors to choose a free slot directly, link to your booking service or [embed its calendar](help:editing.links#embed) if the service allows it.
