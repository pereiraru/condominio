import { existsSync } from 'fs';
import { readFile, unlink } from 'fs/promises';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions, isAdmin } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import {
  canViewUnitAttachment,
  getMimeTypeForExtension,
  isPreviewableAttachment,
  isValidUnitAttachmentCategory,
  resolveSafeAttachmentPath,
  sanitizeDownloadFilename,
} from '@/lib/unitAttachments';

export const dynamic = 'force-dynamic';

export async function GET(
  request: NextRequest,
  { params }: { params: { id: string; attachmentId: string } }
) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  try {
    const attachment = await prisma.unitAttachment.findFirst({
      where: {
        id: params.attachmentId,
        unitId: params.id,
      },
    });

    if (!attachment) {
      return NextResponse.json({ error: 'Documento não encontrado' }, { status: 404 });
    }

    if (!canViewUnitAttachment(session.user, attachment)) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const filePath = resolveSafeAttachmentPath(attachment.filename);
    if (!filePath || !existsSync(filePath)) {
      return NextResponse.json({ error: 'Ficheiro não encontrado' }, { status: 404 });
    }

    const buffer = await readFile(filePath);
    const forceDownload = request.nextUrl.searchParams.get('download') === '1';
    const previewable = isPreviewableAttachment(attachment.filename, attachment.mimeType);
    const disposition = forceDownload || !previewable ? 'attachment' : 'inline';

    const downloadName = sanitizeDownloadFilename(
      attachment.name,
      path.extname(attachment.filename)
    );
    const contentType = getMimeTypeForExtension(attachment.filename);

    return new NextResponse(buffer, {
      headers: {
        'Content-Type': contentType,
        'Content-Disposition': `${disposition}; filename="${downloadName}"`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (error) {
    console.error('Error reading unit attachment:', error);
    return NextResponse.json(
      { error: 'Erro ao ler documento da fração' },
      { status: 500 }
    );
  }
}

export async function PATCH(
  request: NextRequest,
  { params }: { params: { id: string; attachmentId: string } }
) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!isAdmin(session.user?.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const existing = await prisma.unitAttachment.findFirst({
      where: {
        id: params.attachmentId,
        unitId: params.id,
      },
    });

    if (!existing) {
      return NextResponse.json({ error: 'Documento não encontrado' }, { status: 404 });
    }

    const body = await request.json();
    const updateData: {
      name?: string;
      category?: string;
      description?: string | null;
      visibleToResident?: boolean;
    } = {};

    if (body.name !== undefined) {
      if (typeof body.name !== 'string' || !body.name.trim()) {
        return NextResponse.json(
          { error: 'O nome do documento não pode ficar vazio.' },
          { status: 400 }
        );
      }
      updateData.name = body.name.trim();
    }

    if (body.category !== undefined) {
      if (typeof body.category !== 'string' || !isValidUnitAttachmentCategory(body.category)) {
        return NextResponse.json(
          { error: 'Categoria de documento inválida.' },
          { status: 400 }
        );
      }
      updateData.category = body.category;
    }

    if (body.description !== undefined) {
      updateData.description =
        typeof body.description === 'string' && body.description.trim()
          ? body.description.trim()
          : null;
    }

    if (body.visibleToResident !== undefined) {
      if (typeof body.visibleToResident !== 'boolean') {
        return NextResponse.json(
          { error: 'Valor inválido para visibilidade.' },
          { status: 400 }
        );
      }
      updateData.visibleToResident = body.visibleToResident;
    }

    const updated = await prisma.unitAttachment.update({
      where: { id: existing.id },
      data: updateData,
    });

    return NextResponse.json(updated);
  } catch (error) {
    console.error('Error updating unit attachment:', error);
    return NextResponse.json(
      { error: 'Erro ao atualizar documento da fração' },
      { status: 500 }
    );
  }
}

export async function DELETE(
  _request: NextRequest,
  { params }: { params: { id: string; attachmentId: string } }
) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!isAdmin(session.user?.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const existing = await prisma.unitAttachment.findFirst({
      where: {
        id: params.attachmentId,
        unitId: params.id,
      },
    });

    if (!existing) {
      return NextResponse.json({ error: 'Documento não encontrado' }, { status: 404 });
    }

    await prisma.unitAttachment.delete({
      where: { id: existing.id },
    });

    const filePath = resolveSafeAttachmentPath(existing.filename);
    if (filePath && existsSync(filePath)) {
      try {
        await unlink(filePath);
      } catch (unlinkErr) {
        console.error('Failed to unlink attachment file:', unlinkErr);
      }
    }

    return NextResponse.json({ success: true });
  } catch (error) {
    console.error('Error deleting unit attachment:', error);
    return NextResponse.json(
      { error: 'Erro ao apagar documento da fração' },
      { status: 500 }
    );
  }
}
