import { mkdir, writeFile } from 'fs/promises';
import path from 'path';
import { NextRequest, NextResponse } from 'next/server';
import { getServerSession } from 'next-auth';
import { authOptions, canAccessUnit, isAdmin } from '@/lib/auth';
import { prisma } from '@/lib/prisma';
import {
  MAX_UNIT_ATTACHMENT_BYTES,
  buildStoredFilename,
  getMimeTypeForExtension,
  getUnitAttachmentsDir,
  isAllowedAttachmentExtension,
  isValidUnitAttachmentCategory,
} from '@/lib/unitAttachments';

export const dynamic = 'force-dynamic';

export async function GET(
  _request: NextRequest,
  { params }: { params: { id: string } }
) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!canAccessUnit(session.user?.role, session.user?.unitId, params.id)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const unit = await prisma.unit.findUnique({
      where: { id: params.id },
      select: { id: true },
    });

    if (!unit) {
      return NextResponse.json({ error: 'Fração não encontrada' }, { status: 404 });
    }

    const attachments = await prisma.unitAttachment.findMany({
      where: isAdmin(session.user?.role)
        ? { unitId: params.id }
        : { unitId: params.id, visibleToResident: true },
      orderBy: { uploadedAt: 'desc' },
    });

    return NextResponse.json(attachments);
  } catch (error) {
    console.error('Error fetching unit attachments:', error);
    return NextResponse.json(
      { error: 'Erro ao carregar documentos da fração' },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: { id: string } }
) {
  const session = await getServerSession(authOptions);
  if (!session) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  if (!isAdmin(session.user?.role)) {
    return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  }

  try {
    const unit = await prisma.unit.findUnique({
      where: { id: params.id },
      select: { id: true },
    });

    if (!unit) {
      return NextResponse.json({ error: 'Fração não encontrada' }, { status: 404 });
    }

    const formData = await request.formData();
    const file = formData.get('file');

    if (!(file instanceof File) || file.size <= 0) {
      return NextResponse.json(
        { error: 'Selecione um ficheiro válido para carregar.' },
        { status: 400 }
      );
    }

    if (file.size > MAX_UNIT_ATTACHMENT_BYTES) {
      return NextResponse.json(
        { error: 'O ficheiro excede o limite máximo de 15 MB.' },
        { status: 400 }
      );
    }

    if (!isAllowedAttachmentExtension(file.name)) {
      return NextResponse.json(
        {
          error:
            'Tipo de ficheiro não suportado. Formatos permitidos: PDF, PNG, JPG, WEBP, GIF, DOC, DOCX, XLS, XLSX, TXT, CSV.',
        },
        { status: 400 }
      );
    }

    const rawName = formData.get('name');
    const trimmedName = typeof rawName === 'string' ? rawName.trim() : '';
    const name = trimmedName || path.parse(file.name).name || file.name;

    const rawCategory = formData.get('category');
    const category = typeof rawCategory === 'string' && rawCategory.trim() ? rawCategory.trim() : 'other';
    if (!isValidUnitAttachmentCategory(category)) {
      return NextResponse.json(
        { error: 'Categoria de documento inválida.' },
        { status: 400 }
      );
    }

    const rawDescription = formData.get('description');
    const description =
      typeof rawDescription === 'string' && rawDescription.trim()
        ? rawDescription.trim()
        : null;

    const rawVisible = formData.get('visibleToResident');
    const visibleToResident = rawVisible === 'false' ? false : true;

    const uploadDir = getUnitAttachmentsDir();
    await mkdir(uploadDir, { recursive: true });

    const storedFilename = buildStoredFilename(params.id, file.name);
    const filepath = path.join(uploadDir, storedFilename);
    const buffer = Buffer.from(await file.arrayBuffer());
    await writeFile(filepath, buffer);

    const uploadedBy = session.user?.name || session.user?.email || 'Administração';

    const attachment = await prisma.unitAttachment.create({
      data: {
        unitId: params.id,
        name,
        category,
        description,
        filename: storedFilename,
        mimeType: getMimeTypeForExtension(storedFilename),
        size: file.size,
        visibleToResident,
        uploadedBy,
      },
    });

    return NextResponse.json(attachment, { status: 201 });
  } catch (error) {
    console.error('Error uploading unit attachment:', error);
    return NextResponse.json(
      { error: 'Erro ao guardar documento da fração' },
      { status: 500 }
    );
  }
}
