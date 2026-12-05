import express, { type Request, type Response } from 'express';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import { z } from 'zod';
import {
  addToCart,
  claimGuestOrderAccount,
  createCodOrderFromCart,
  createOrderServiceRequest,
  createProductReview,
  getCart,
  getOrCreateUser,
  getProductWithDetailsBySlug,
  getWishlist,
  initiateRazorpayOrderFromCart,
  linkGuestActivityToUser,
  listActiveCoupons,
  listCategories,
  listOrdersForUserOrSession,
  listProducts,
  loginEmailUser,
  lookupOrder,
  mergeLocalGuestItemsIntoSession,
  registerEmailUser,
  removeCartItem,
  submitContactInquiry,
  subscribeNewsletter,
  syncRazorpayWebhookEvent,
  toggleWishlistItem,
  updateCartItem,
  validateCouponForSession,
  verifyAndConfirmRazorpayPayment,
} from './src/db/repository.ts';
import {
  attachSessionContext,
  type AuthRequest,
} from './src/middleware/auth.ts';
import {
  getRazorpayConfig,
  verifyRazorpayWebhookSignature,
} from './src/lib/razorpay.ts';
import { signCustomerToken } from './src/lib/sessionAuth.ts';
import {
  isValidIndianPincode,
  normalizeIndianMobile,
  type PriceRangeKey,
  type ShippingMethodKey,
} from './src/utils/commerce.ts';
import {
  createAdminRouter,
  createPublicStorefrontRouter,
} from './src/routes/adminRoutes.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';

// Zod Validation Schemas
const registerSchema = z.object({
  name: z.string().trim().min(2, 'Please enter your full name').max(120),
  email: z.string().trim().email('Please enter a valid email address'),
  phone: z
    .string()
    .trim()
    .optional()
    .transform((v) => (v && v.length > 0 ? v : undefined))
    .refine((v) => !v || normalizeIndianMobile(v) !== null, {
      message: 'Please enter a valid 10-digit Indian mobile number',
    }),
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters long')
    .max(128),
});

const loginSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address'),
  password: z.string().min(1, 'Please enter your password').max(128),
});

const claimAccountSchema = z.object({
  password: z
    .string()
    .min(8, 'Password must be at least 8 characters long')
    .max(128),
});

const addToCartSchema = z.object({
  productId: z.number().int().positive(),
  purchaseMode: z.enum(['set', 'individual']).optional().default('set'),
  componentName: z.string().trim().max(160).optional().default(''),
  selectedSize: z.string().trim().min(1).max(24).default('M'),
  selectedBangleSize: z.string().trim().max(24).optional().default(''),
  quantity: z.number().int().min(1).max(10).default(1),
  couponCode: z.string().trim().max(40).nullable().optional(),
});

const updateCartSchema = z.object({
  quantity: z.number().int().min(0).max(20).optional(),
  selectedSize: z.string().trim().min(1).max(24).optional(),
  selectedBangleSize: z.string().trim().max(24).optional(),
  couponCode: z.string().trim().max(40).nullable().optional(),
});

const mergeCartSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.number().int().positive(),
        purchaseMode: z.enum(['set', 'individual']).optional().default('set'),
        componentName: z.string().trim().max(160).optional().default(''),
        selectedSize: z.string().trim().min(1).max(24).default('M'),
        selectedBangleSize: z.string().trim().max(24).optional().default(''),
        quantity: z.number().int().min(1).max(10).default(1),
      }),
    )
    .max(30),
});

const couponApplySchema = z.object({
  code: z.string().trim().min(2, 'Please enter a coupon code').max(40),
  shippingMethod: z.enum(['standard', 'express']).optional().default('standard'),
});

const toggleWishlistSchema = z.object({
  productId: z.number().int().positive(),
});

const productReviewSchema = z.object({
  authorName: z.string().trim().min(2, 'Please enter your name').max(100),
  authorEmail: z
    .string()
    .trim()
    .email('Please enter a valid email')
    .optional()
    .or(z.literal('')),
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().min(3, 'Please add a short headline').max(140),
  comment: z
    .string()
    .trim()
    .min(10, 'Please share a few words about the craftsmanship or fit')
    .max(1500),
});

const checkoutPayloadSchema = z.object({
  customerName: z.string().trim().min(2, 'Please enter your full name').max(120),
  customerEmail: z.string().trim().email('Please enter a valid email address'),
  customerPhone: z
    .string()
    .trim()
    .refine((v) => normalizeIndianMobile(v) !== null, {
      message:
        'Please enter a valid 10-digit Indian mobile number (starting with 6–9)',
    }),
  houseStreet: z
    .string()
    .trim()
    .min(5, 'Please enter your house number, building, and street')
    .max(240),
  landmark: z.string().trim().max(160).optional().default(''),
  city: z.string().trim().min(2, 'Please enter your city').max(80),
  state: z.string().trim().min(2, 'Please select your state').max(80),
  pincode: z
    .string()
    .trim()
    .refine((v) => isValidIndianPincode(v), {
      message: 'Please enter a valid 6-digit Indian PIN code',
    }),
  shippingMethod: z.enum(['standard', 'express']).default('standard'),
  couponCode: z.string().trim().max(40).nullable().optional(),
  notes: z.string().trim().max(400).optional(),
});

const razorpayVerifySchema = z.object({
  orderNumber: z.string().trim().min(5).max(40),
  razorpayOrderId: z.string().trim().min(5).max(80),
  razorpayPaymentId: z.string().trim().min(5).max(80),
  razorpaySignature: z.string().trim().min(16).max(256),
});

const orderRequestSchema = z.object({
  requestType: z.enum(['cancellation', 'return_refund']),
  reason: z.string().trim().min(3, 'Please choose or enter a reason').max(160),
  details: z.string().trim().max(1000).optional(),
  contactHint: z.string().trim().max(120).optional(),
});

const newsletterSchema = z.object({
  email: z.string().trim().email('Please enter a valid email address'),
});

const contactSchema = z.object({
  name: z.string().trim().min(2, 'Please enter your name').max(120),
  email: z.string().trim().email('Please enter a valid email address'),
  phone: z.string().trim().max(24).optional(),
  subject: z.string().trim().min(2, 'Please enter a subject').max(160),
  message: z.string().trim().min(10, 'Please share a few more details').max(2000),
});

function resolveSessionKey(req: AuthRequest): string | null {
  if (req.user?.uid) return `uid_${req.user.uid}`;
  if (req.guestToken) return req.guestToken;
  return null;
}

function parseShippingMethod(raw: unknown): ShippingMethodKey {
  return raw === 'express' ? 'express' : 'standard';
}

export async function createApp() {
  const app = express();

  app.disable('x-powered-by');

  // CRITICAL: Razorpay Webhook MUST receive raw request body bytes BEFORE express.json()
  app.post(
    '/api/webhooks/razorpay',
    express.raw({ type: 'application/json', limit: '1mb' }),
    async (req: Request, res: Response) => {
      try {
        const cfg = getRazorpayConfig();
        if (!cfg.webhookConfigured) {
          return res.status(503).json({
            error: 'Razorpay webhook secret is not configured on this server.',
          });
        }

        const signatureHeader = String(
          req.headers['x-razorpay-signature'] || '',
        );
        const rawBody = Buffer.isBuffer(req.body)
          ? req.body
          : Buffer.from(
              typeof req.body === 'string'
                ? req.body
                : JSON.stringify(req.body ?? {}),
            );

        const valid = verifyRazorpayWebhookSignature({
          rawBody,
          signatureHeader,
        });

        if (!valid) {
          return res.status(401).json({ error: 'Invalid webhook signature' });
        }

        const payload = JSON.parse(rawBody.toString('utf8'));
        const result = await syncRazorpayWebhookEvent(payload);
        res.status(200).json({ received: true, ...result });
      } catch (error: any) {
        console.error('Razorpay webhook error:', error);
        res.status(400).json({ error: 'Webhook processing failed' });
      }
    },
  );

  const defaultJsonParser = express.json({ limit: '1mb' });
  const uploadJsonParser = express.json({ limit: '12mb' });
  app.use((req, res, next) => {
    if (req.path === '/api/admin/uploads') {
      return uploadJsonParser(req, res, next);
    }
    return defaultJsonParser(req, res, next);
  });

  // Serve public assets (videos, uploaded product/CMS media, etc.)
  const publicDir = path.resolve(__dirname, 'public');
  // Vercel's filesystem is read-only except /tmp, so uploads go there (non-persistent).
  const publicUploadsDir = process.env.VERCEL
    ? path.join(os.tmpdir(), 'uploads')
    : path.resolve(publicDir, 'uploads');
  try {
    fs.mkdirSync(publicUploadsDir, { recursive: true });
  } catch (err) {
    console.warn('Could not create uploads dir:', err);
  }
  app.use(express.static(publicDir));

  // Mount Admin Portal API BEFORE customer attachSessionContext so admin auth is completely isolated
  app.use('/api/admin', createAdminRouter(publicUploadsDir));

  // Public Storefront CMS Config & First-Party Analytics Ingestion
  app.use('/api', createPublicStorefrontRouter());

  // Attach guest session and optional Bearer Auth context (Email or Firebase Google)
  app.use('/api', attachSessionContext);

  // Health endpoint
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true });
  });

  // ==========================================
  // Customer Authentication & Guest Account Sync
  // ==========================================
  app.get('/api/auth/me', (req: AuthRequest, res: Response) => {
    if (!req.user) {
      return res.json({ user: null });
    }
    res.json({
      user: {
        uid: req.user.uid,
        email: req.user.email,
        displayName: req.user.displayName ?? null,
        authProvider: req.user.authProvider,
      },
    });
  });

  app.post('/api/auth/register', async (req: AuthRequest, res: Response) => {
    try {
      const parsed = registerSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Please check your details',
        });
      }
      const normalizedPhone = parsed.data.phone
        ? normalizeIndianMobile(parsed.data.phone) ?? parsed.data.phone
        : undefined;

      const created = await registerEmailUser({
        name: parsed.data.name,
        email: parsed.data.email,
        phone: normalizedPhone,
        password: parsed.data.password,
        guestToken: req.guestToken,
      });

      const token = signCustomerToken({
        uid: created.uid,
        email: created.email,
        displayName: created.displayName,
        authProvider: 'email',
      });

      res.status(201).json({
        token,
        user: {
          uid: created.uid,
          email: created.email,
          displayName: created.displayName,
          phone: created.phone,
          authProvider: 'email' as const,
        },
      });
    } catch (error: any) {
      const status = error.message?.includes('already exists') ? 409 : 400;
      res
        .status(status)
        .json({ error: error.message || 'Could not create account' });
    }
  });

  app.post('/api/auth/login', async (req: AuthRequest, res: Response) => {
    try {
      const parsed = loginSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error:
            parsed.error.issues[0]?.message ||
            'Please enter email and password',
        });
      }

      const account = await loginEmailUser({
        email: parsed.data.email,
        password: parsed.data.password,
        guestToken: req.guestToken,
      });

      const token = signCustomerToken({
        uid: account.uid,
        email: account.email,
        displayName: account.displayName,
        authProvider: 'email',
      });

      res.json({
        token,
        user: {
          uid: account.uid,
          email: account.email,
          displayName: account.displayName,
          phone: account.phone,
          authProvider: 'email' as const,
        },
      });
    } catch (error: any) {
      res
        .status(401)
        .json({ error: error.message || 'Invalid email or password' });
    }
  });

  // Syncs Google-authenticated user profile & merges guest cart/wishlist/orders
  app.post('/api/auth/sync-google', async (req: AuthRequest, res: Response) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const userRecord = await getOrCreateUser(
        req.user.uid,
        req.user.email,
        req.user.displayName,
        'google',
      );
      await linkGuestActivityToUser({
        userUid: req.user.uid,
        userEmail: req.user.email,
        guestToken: req.guestToken,
      });
      res.json({
        user: {
          uid: userRecord.uid,
          email: userRecord.email,
          displayName: userRecord.displayName,
          phone: userRecord.phone,
          authProvider: 'google' as const,
        },
      });
    } catch (error: any) {
      res
        .status(500)
        .json({ error: error.message || 'Failed to sync Google account' });
    }
  });

  // ==========================================
  // Catalog: Categories, Products & Reviews
  // ==========================================
  app.get('/api/categories', async (req: Request, res: Response) => {
    try {
      const kindParam = req.query.kind;
      const kind =
        kindParam === 'set' || kindParam === 'collection'
          ? kindParam
          : undefined;
      const rows = await listCategories(kind);
      res.json({ categories: rows });
    } catch (error: any) {
      res
        .status(500)
        .json({ error: error.message || 'Failed to load categories' });
    }
  });

  app.get('/api/products', async (req: Request, res: Response) => {
    try {
      const priceRangeRaw = String(req.query.priceRange || 'all');
      const allowedRanges: PriceRangeKey[] = [
        'all',
        'under-999',
        '999-1999',
        '1999-2999',
        'above-2999',
      ];
      const priceRange = allowedRanges.includes(priceRangeRaw as PriceRangeKey)
        ? (priceRangeRaw as PriceRangeKey)
        : 'all';

      const sortRaw = String(req.query.sort || 'featured');
      const sort =
        sortRaw === 'price-asc' ||
        sortRaw === 'price-desc' ||
        sortRaw === 'newest'
          ? sortRaw
          : 'featured';

      const rows = await listProducts({
        setCategory:
          typeof req.query.setCategory === 'string'
            ? req.query.setCategory
            : undefined,
        collection:
          typeof req.query.collection === 'string'
            ? req.query.collection
            : undefined,
        occasion:
          typeof req.query.occasion === 'string'
            ? req.query.occasion
            : undefined,
        priceRange,
        search:
          typeof req.query.search === 'string' ? req.query.search : undefined,
        newArrivals: req.query.newArrivals === 'true',
        bestsellers: req.query.bestsellers === 'true',
        kurtiBanglePairs: req.query.kurtiBanglePairs === 'true',
        showroomChamber:
          typeof req.query.showroomChamber === 'string'
            ? req.query.showroomChamber
            : undefined,
        sort,
      });

      res.json({ products: rows });
    } catch (error: any) {
      res
        .status(500)
        .json({ error: error.message || 'Failed to load products' });
    }
  });

  app.get('/api/products/:slug', async (req: Request, res: Response) => {
    try {
      const slug = String(req.params.slug || '').trim();
      if (!slug) {
        return res.status(400).json({ error: 'Invalid product slug' });
      }
      const details = await getProductWithDetailsBySlug(slug);
      if (!details) {
        return res.status(404).json({ error: 'Product not found' });
      }
      res.json(details);
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to load product' });
    }
  });

  app.post(
    '/api/products/:slug/reviews',
    async (req: AuthRequest, res: Response) => {
      try {
        const slug = String(req.params.slug || '').trim();
        const details = await getProductWithDetailsBySlug(slug);
        if (!details) {
          return res.status(404).json({ error: 'Product not found' });
        }

        const parsed = productReviewSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message || 'Please check your review',
          });
        }

        const review = await createProductReview({
          productId: details.product.id,
          authorName: parsed.data.authorName,
          authorEmail: parsed.data.authorEmail || req.user?.email || undefined,
          rating: parsed.data.rating,
          title: parsed.data.title,
          comment: parsed.data.comment,
        });

        const refreshed = await getProductWithDetailsBySlug(slug);
        res.status(201).json({
          review,
          reviews: refreshed?.reviews ?? [review],
          averageRating: refreshed?.averageRating ?? review.rating,
          reviewCount: refreshed?.reviewCount ?? 1,
        });
      } catch (error: any) {
        res
          .status(500)
          .json({ error: error.message || 'Could not save review' });
      }
    },
  );

  // ==========================================
  // Coupons & Shopping Bag
  // ==========================================
  app.get('/api/coupons', async (_req: Request, res: Response) => {
    try {
      const list = await listActiveCoupons();
      res.json({ coupons: list });
    } catch (error: any) {
      res
        .status(500)
        .json({ error: error.message || 'Failed to load offers' });
    }
  });

  app.get('/api/cart', async (req: AuthRequest, res: Response) => {
    try {
      const sessionKey = resolveSessionKey(req);
      if (!sessionKey) {
        return res.status(400).json({ error: 'Missing guest session token' });
      }
      const couponCode =
        typeof req.query.couponCode === 'string' ? req.query.couponCode : null;
      const shippingMethod = parseShippingMethod(req.query.shippingMethod);
      const cart = await getCart(sessionKey, { couponCode, shippingMethod });
      res.json(cart);
    } catch (error: any) {
      res
        .status(500)
        .json({ error: error.message || 'Failed to load shopping bag' });
    }
  });

  app.post('/api/cart/coupon', async (req: AuthRequest, res: Response) => {
    try {
      const sessionKey = resolveSessionKey(req);
      if (!sessionKey) {
        return res.status(400).json({ error: 'Missing guest session token' });
      }
      const parsed = couponApplySchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Enter a coupon code',
        });
      }
      const result = await validateCouponForSession(
        sessionKey,
        parsed.data.code,
        parsed.data.shippingMethod,
      );
      res.json(result);
    } catch (error: any) {
      res
        .status(400)
        .json({ error: error.message || 'Could not apply coupon code' });
    }
  });

  app.post('/api/cart/items', async (req: AuthRequest, res: Response) => {
    try {
      const sessionKey = resolveSessionKey(req);
      if (!sessionKey) {
        return res.status(400).json({ error: 'Missing guest session token' });
      }
      const parsed = addToCartSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid cart item payload',
        });
      }
      const cart = await addToCart({
        sessionToken: sessionKey,
        userUid: req.user?.uid,
        ...parsed.data,
      });
      res.status(201).json(cart);
    } catch (error: any) {
      const status =
        error.message === 'Product not found.'
          ? 404
          : error.message?.includes('out of stock')
            ? 409
            : 500;
      res
        .status(status)
        .json({ error: error.message || 'Failed to add to bag' });
    }
  });

  app.patch('/api/cart/items/:id', async (req: AuthRequest, res: Response) => {
    try {
      const sessionKey = resolveSessionKey(req);
      if (!sessionKey) {
        return res.status(400).json({ error: 'Missing guest session token' });
      }
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid cart item id' });
      }
      const parsed = updateCartSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Invalid cart update',
        });
      }
      const cart = await updateCartItem({
        sessionToken: sessionKey,
        cartItemId: id,
        quantity: parsed.data.quantity,
        selectedSize: parsed.data.selectedSize,
        selectedBangleSize: parsed.data.selectedBangleSize,
        couponCode: parsed.data.couponCode,
      });
      res.json(cart);
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to update bag' });
    }
  });

  app.delete('/api/cart/items/:id', async (req: AuthRequest, res: Response) => {
    try {
      const sessionKey = resolveSessionKey(req);
      if (!sessionKey) {
        return res.status(400).json({ error: 'Missing guest session token' });
      }
      const id = Number(req.params.id);
      if (!Number.isInteger(id) || id <= 0) {
        return res.status(400).json({ error: 'Invalid cart item id' });
      }
      const couponCode =
        typeof req.query.couponCode === 'string' ? req.query.couponCode : null;
      const cart = await removeCartItem(sessionKey, id, couponCode);
      res.json(cart);
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to remove item' });
    }
  });

  app.post('/api/cart/merge', async (req: AuthRequest, res: Response) => {
    try {
      const sessionKey = resolveSessionKey(req);
      if (!sessionKey) {
        return res.status(400).json({ error: 'Missing guest session token' });
      }
      const parsed = mergeCartSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid cart merge payload' });
      }
      const cart = await mergeLocalGuestItemsIntoSession({
        sessionToken: sessionKey,
        userUid: req.user?.uid,
        items: parsed.data.items,
      });
      res.json(cart);
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Failed to merge bag' });
    }
  });

  app.post('/api/cart/validate', async (req: AuthRequest, res: Response) => {
    try {
      const sessionKey = resolveSessionKey(req);
      if (!sessionKey) {
        return res.status(400).json({ error: 'Missing guest session token' });
      }
      const couponCode =
        typeof req.body?.couponCode === 'string' ? req.body.couponCode : null;
      const shippingMethod = parseShippingMethod(req.body?.shippingMethod);
      const cart = await getCart(sessionKey, { couponCode, shippingMethod });
      res.json({
        valid: cart.items.length > 0 && cart.inventoryIssues.length === 0,
        cart,
      });
    } catch (error: any) {
      res
        .status(500)
        .json({ error: error.message || 'Inventory validation failed' });
    }
  });

  // ==========================================
  // Wishlist
  // ==========================================
  app.get('/api/wishlist', async (req: AuthRequest, res: Response) => {
    try {
      const sessionKey = resolveSessionKey(req);
      if (!sessionKey) {
        return res.status(400).json({ error: 'Missing guest session token' });
      }
      const items = await getWishlist(sessionKey);
      res.json({ items });
    } catch (error: any) {
      res
        .status(500)
        .json({ error: error.message || 'Failed to load wishlist' });
    }
  });

  app.post('/api/wishlist/toggle', async (req: AuthRequest, res: Response) => {
    try {
      const sessionKey = resolveSessionKey(req);
      if (!sessionKey) {
        return res.status(400).json({ error: 'Missing guest session token' });
      }
      const parsed = toggleWishlistSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({ error: 'Invalid product ID' });
      }
      const result = await toggleWishlistItem(
        sessionKey,
        parsed.data.productId,
        req.user?.uid,
      );
      res.json(result);
    } catch (error: any) {
      res
        .status(500)
        .json({ error: error.message || 'Failed to update wishlist' });
    }
  });

  // ==========================================
  // Razorpay Payments & Orders
  // ==========================================
  app.get('/api/payments/config', (_req: Request, res: Response) => {
    const cfg = getRazorpayConfig();
    // NEVER expose keySecret or webhookSecret to the browser
    res.json({
      razorpayConfigured: cfg.configured,
      isTestMode: cfg.isTestMode,
      keyId: cfg.configured ? cfg.keyId : null,
      currency: 'INR',
      supportedMethods: ['UPI', 'Credit & Debit Cards', 'Net Banking', 'Wallets'],
    });
  });

  app.post(
    '/api/payments/razorpay/create-order',
    async (req: AuthRequest, res: Response) => {
      try {
        const sessionKey = resolveSessionKey(req);
        if (!sessionKey) {
          return res.status(400).json({ error: 'Missing guest session token' });
        }
        const parsed = checkoutPayloadSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message ||
              'Please review your contact and delivery details',
            fieldErrors: parsed.error.flatten().fieldErrors,
          });
        }

        const normalizedPhone =
          normalizeIndianMobile(parsed.data.customerPhone) ??
          parsed.data.customerPhone;

        const rzpSession = await initiateRazorpayOrderFromCart({
          sessionToken: sessionKey,
          userUid: req.user?.uid,
          customerName: parsed.data.customerName,
          customerEmail: parsed.data.customerEmail,
          customerPhone: normalizedPhone,
          houseStreet: parsed.data.houseStreet,
          landmark: parsed.data.landmark,
          city: parsed.data.city,
          state: parsed.data.state,
          pincode: parsed.data.pincode,
          shippingMethod: parsed.data.shippingMethod,
          couponCode: parsed.data.couponCode,
          notes: parsed.data.notes,
        });

        res.status(201).json(rzpSession);
      } catch (error: any) {
        const status = error.message?.includes('not configured')
          ? 503
          : error.message === 'Your shopping bag is empty.' ||
              error.message?.includes('Only ') ||
              error.message?.includes('out of stock')
            ? 400
            : 500;
        res
          .status(status)
          .json({ error: error.message || 'Could not initiate Razorpay order' });
      }
    },
  );

  app.post(
    '/api/payments/razorpay/verify',
    async (req: AuthRequest, res: Response) => {
      try {
        const sessionKey = resolveSessionKey(req);
        if (!sessionKey) {
          return res.status(400).json({ error: 'Missing guest session token' });
        }
        const parsed = razorpayVerifySchema.safeParse(req.body);
        if (!parsed.success) {
          return res
            .status(400)
            .json({ error: 'Incomplete Razorpay payment verification payload' });
        }

        const order = await verifyAndConfirmRazorpayPayment({
          ...parsed.data,
          sessionToken: sessionKey,
        });

        res.json({ verified: true, order });
      } catch (error: any) {
        res.status(400).json({
          verified: false,
          error:
            error.message ||
            'Payment verification failed. Order has not been marked paid.',
        });
      }
    },
  );

  // Cash on Delivery order placement (payment_status = 'cod_pending')
  app.post('/api/orders', async (req: AuthRequest, res: Response) => {
    try {
      const sessionKey = resolveSessionKey(req);
      if (!sessionKey) {
        return res.status(400).json({ error: 'Missing guest session token' });
      }
      const parsed = checkoutPayloadSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error:
            parsed.error.issues[0]?.message || 'Please check shipping details',
          fieldErrors: parsed.error.flatten().fieldErrors,
        });
      }

      const normalizedPhone =
        normalizeIndianMobile(parsed.data.customerPhone) ??
        parsed.data.customerPhone;

      const order = await createCodOrderFromCart({
        sessionToken: sessionKey,
        userUid: req.user?.uid,
        customerName: parsed.data.customerName,
        customerEmail: parsed.data.customerEmail,
        customerPhone: normalizedPhone,
        houseStreet: parsed.data.houseStreet,
        landmark: parsed.data.landmark,
        city: parsed.data.city,
        state: parsed.data.state,
        pincode: parsed.data.pincode,
        shippingMethod: parsed.data.shippingMethod,
        couponCode: parsed.data.couponCode,
        notes: parsed.data.notes,
      });

      res.status(201).json({ order });
    } catch (error: any) {
      const status =
        error.message === 'Your shopping bag is empty.' ||
        error.message?.startsWith('Only ')
          ? 400
          : 500;
      res
        .status(status)
        .json({ error: error.message || 'Failed to place order' });
    }
  });

  // Post-order guest account creation
  app.post(
    '/api/orders/:orderNumber/claim-account',
    async (req: AuthRequest, res: Response) => {
      try {
        const orderNumber = String(req.params.orderNumber || '').trim();
        const parsed = claimAccountSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message ||
              'Password must be at least 8 characters',
          });
        }

        const created = await claimGuestOrderAccount({
          orderNumber,
          password: parsed.data.password,
          guestToken: req.guestToken,
        });

        const token = signCustomerToken({
          uid: created.uid,
          email: created.email,
          displayName: created.displayName,
          authProvider: 'email',
        });

        res.status(201).json({
          token,
          user: {
            uid: created.uid,
            email: created.email,
            displayName: created.displayName,
            phone: created.phone,
            authProvider: 'email' as const,
          },
        });
      } catch (error: any) {
        const status = error.message?.includes('already exists') ? 409 : 400;
        res
          .status(status)
          .json({ error: error.message || 'Could not create account' });
      }
    },
  );

  // Order Cancellation & Return/Refund Requests
  app.post(
    '/api/orders/:orderNumber/requests',
    async (req: AuthRequest, res: Response) => {
      try {
        const orderNumber = String(req.params.orderNumber || '').trim();
        const parsed = orderRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          return res.status(400).json({
            error:
              parsed.error.issues[0]?.message ||
              'Please provide a reason for your request',
          });
        }

        const sessionKey = resolveSessionKey(req);
        const result = await createOrderServiceRequest({
          orderNumber,
          requestType: parsed.data.requestType,
          reason: parsed.data.reason,
          details: parsed.data.details,
          userUid: req.user?.uid,
          sessionToken: sessionKey ?? req.guestToken,
          contactHint: parsed.data.contactHint,
        });

        res.status(201).json(result);
      } catch (error: any) {
        const status = error.message?.includes('not found')
          ? 404
          : error.message?.includes('Please sign in')
            ? 403
            : 400;
        res
          .status(status)
          .json({ error: error.message || 'Could not submit request' });
      }
    },
  );

  app.get('/api/orders', async (req: AuthRequest, res: Response) => {
    try {
      const list = await listOrdersForUserOrSession({
        userUid: req.user?.uid,
        userEmail: req.user?.email,
        sessionToken: req.guestToken,
      });
      res.json({ orders: list });
    } catch (error: any) {
      res
        .status(500)
        .json({ error: error.message || 'Failed to fetch orders' });
    }
  });

  app.get(
    '/api/orders/track/:orderNumber',
    async (req: Request, res: Response) => {
      try {
        const orderNumber = String(req.params.orderNumber || '').trim();
        const contact =
          typeof req.query.contact === 'string' ? req.query.contact : undefined;
        if (!orderNumber || orderNumber.length < 5) {
          return res
            .status(400)
            .json({ error: 'Please enter a valid order number' });
        }
        const order = await lookupOrder(orderNumber, contact);
        if (!order) {
          return res.status(404).json({
            error:
              'We could not find an order matching those details. Please double-check your order number.',
          });
        }
        res.json({ order });
      } catch (error: any) {
        res.status(500).json({ error: error.message || 'Order lookup failed' });
      }
    },
  );

  // Newsletter
  app.post('/api/newsletter', async (req: Request, res: Response) => {
    try {
      const parsed = newsletterSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Please enter a valid email',
        });
      }
      const result = await subscribeNewsletter(parsed.data.email);
      res.status(201).json(result);
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Subscription failed' });
    }
  });

  // Contact Inquiry
  app.post('/api/contact', async (req: Request, res: Response) => {
    try {
      const parsed = contactSchema.safeParse(req.body);
      if (!parsed.success) {
        return res.status(400).json({
          error: parsed.error.issues[0]?.message || 'Please complete all fields',
          fieldErrors: parsed.error.flatten().fieldErrors,
        });
      }
      const inquiry = await submitContactInquiry(parsed.data);
      res.status(201).json({ inquiry });
    } catch (error: any) {
      res.status(500).json({ error: error.message || 'Could not send message' });
    }
  });

  return app;
}

async function startLocalServer() {
  const app = await createApp();

  if (!isProduction) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req: Request, res: Response) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(
      `Zari & Loom boutique server listening on http://localhost:${PORT}`,
    );
  });
}

// On Vercel the app is served through api/index.js (see vercel-entry.ts), so don't listen.
if (!process.env.VERCEL) {
  startLocalServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
