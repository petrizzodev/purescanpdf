/**
 * API Route: /api/storage/route.ts
 *
 * Provides signed upload and download URLs for Cloudflare R2 (S3-compatible).
 * The browser uploads the final PDF directly to R2, and gets a 1-hour download link.
 *
 * Environment variables required:
 *   R2_ACCOUNT_ID      – Cloudflare account ID
 *   R2_ACCESS_KEY_ID   – R2 access key
 *   R2_SECRET_ACCESS_KEY – R2 secret key
 *   R2_BUCKET_NAME     – Bucket name
 *   R2_PUBLIC_DOMAIN   – (optional) Custom domain for public access
 */

import { NextRequest, NextResponse } from "next/server";
import { S3Client, PutObjectCommand, GetObjectCommand } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { randomUUID } from "crypto";

const EXPIRY_SECONDS = 3600; // 1 hour

function getR2Client(): S3Client {
    const accountId = process.env.R2_ACCOUNT_ID!;
    return new S3Client({
        region: "auto",
        endpoint: `https://${accountId}.r2.cloudflarestorage.com`,
        credentials: {
            accessKeyId: process.env.R2_ACCESS_KEY_ID!,
            secretAccessKey: process.env.R2_SECRET_ACCESS_KEY!,
        },
    });
}

export async function POST(req: NextRequest) {
    try {
        const body = await req.json();
        const fileName = body.fileName as string | undefined;
        const action = body.action as "upload" | "download" | undefined;

        if (!action) {
            return NextResponse.json({ error: "Missing action" }, { status: 400 });
        }

        const bucket = process.env.R2_BUCKET_NAME!;
        const r2 = getR2Client();

        if (action === "upload") {
            // Generate a unique object key
            const key = `pdfs/${randomUUID()}-${Date.now()}.pdf`;

            const command = new PutObjectCommand({
                Bucket: bucket,
                Key: key,
                ContentType: "application/pdf",
            });

            const uploadUrl = await getSignedUrl(r2, command, {
                expiresIn: EXPIRY_SECONDS,
            });

            return NextResponse.json({ uploadUrl, key });
        }

        if (action === "download") {
            const key = body.key as string | undefined;
            if (!key) {
                return NextResponse.json({ error: "Missing key" }, { status: 400 });
            }

            const command = new GetObjectCommand({
                Bucket: bucket,
                Key: key,
                ResponseContentDisposition: `attachment; filename="${fileName ?? "enhanced.pdf"}"`,
            });

            const downloadUrl = await getSignedUrl(r2, command, {
                expiresIn: EXPIRY_SECONDS,
            });

            return NextResponse.json({ downloadUrl, expiresIn: EXPIRY_SECONDS });
        }

        return NextResponse.json({ error: "Unknown action" }, { status: 400 });
    } catch (err) {
        console.error("[/api/storage] Error:", err);
        return NextResponse.json(
            { error: "Internal server error" },
            { status: 500 }
        );
    }
}
