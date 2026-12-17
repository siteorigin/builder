---
id: editing.shop
title: Add a shop to an existing site
summary: Connect Shopify, show products on a page or use a payment link for a single offer.
aliases:
  - online store
  - ecommerce
  - sell products
  - accept payments
---

You can add a shop later and keep the pages you already have. Choose a starter for the site you need today.
Sample products let you try a layout. For live checkout, open **Site settings** and choose **Shopify store**
to connect your own store. For a single offer you can put a payment link from your provider on a button.

## Connect a Shopify store {#connect}

You can add a Shopify shop to an existing project even if you started without a shop design.
On the computer hosting the project, open it for editing and leave Content mode.

1. Open **Site settings** and choose **Shopify store**.
2. Choose **My store** and enter the permanent address ending in `.myshopify.com` in **Store address**.
   Leave the Storefront public access token blank unless your store requires it.
3. Choose **Test connection**, check the result and choose **Connect** to save the store.

A successful connection can still have an empty catalog. Check that the products are available to visitors.
For live ecommerce, publish the site with a live store connected. Buyers complete checkout on Shopify.
The demo store and the editor preview take no payments.

## Show products on a page {#products}

Open the page, choose **Insert** and search for `shop`. The available sections depend on your installed themes.
For example, Foundation includes **Product grid** and **Product card**. Select the section on the page and choose
the product or collection in the Inspector. If you switch from the demo store to your own, select the products
and collections again.

After you connect a store, open **Pages**, find **Shopify storefront** and choose **Edit template** for the product
or collection layout. Check the product page for buying controls. If the site and default themes lack compatible
**Product details**, the default product page can show the product without a way to buy it.

## Use a payment link on a button {#payment-link}

To accept a deposit or sell a single item, you can use a payment link without adding a store.
Get the hosted checkout address from a supported provider such as Stripe or PayPal.

1. Select the button on the page.
2. In the Inspector, choose **Payment link** under **Link type**.
3. Paste the secure address supplied by the provider into **Checkout link**.

The optional **Price** is the text visitors see. The payment provider sets the amount charged.

## Link out to an external Shopify store {#external}

For a shop you already run elsewhere, add a button to the page or edit a menu item. Choose **Web address** as the destination and paste the public address of the store or product. Visitors follow the link to shop there. This only needs the public link. Keep your account details private.

To display products from your store directly on this site, [connect Shopify](help:editing.shop#connect) and [add a shop section](help:editing.shop#products).
