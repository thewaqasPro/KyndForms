import { FieldKindEnum } from '@kyndform/shared-types-enums'
import { google } from 'googleapis'
import got from 'got'
import { Readable } from 'stream'

import { helper } from '@kyndform/utils'
import { FormModel, SubmissionModel } from '@model'
import { skipDelivery } from '@utils'

export interface GoogleDriveConfig {
  folderId: string
  clientEmail: string
  privateKey: string
}

interface RunArgs {
  config: GoogleDriveConfig
  submission: SubmissionModel
  form: FormModel
}

export default {
  id: 'google-drive',
  name: 'Google Drive',
  description:
    'Automatically upload form responses and respondent-uploaded files directly into your Google Drive folder.',
  icon: '/static/google-drive.png',
  settings: [
    {
      type: 'text',
      name: 'folderId',
      label: 'Google Drive Folder ID',
      placeholder: 'e.g. 1a2b3c4d5e6f7g8h9i0j',
      required: true,
      description:
        'The Folder ID from your Google Drive URL (make sure the folder is shared with the Service Account email)'
    },
    {
      type: 'text',
      name: 'clientEmail',
      label: 'Google Service Account Email',
      placeholder: 'your-service-account@project.iam.gserviceaccount.com',
      required: true
    },
    {
      type: 'textarea',
      name: 'privateKey',
      label: 'Google Service Account Private Key',
      placeholder: '-----BEGIN PRIVATE KEY-----\n...',
      required: true
    }
  ],
  run: async ({ config, submission, form }: RunArgs) => {
    if (!config?.folderId || !config?.clientEmail || !config?.privateKey) {
      return skipDelivery('Missing Google Drive folder ID or service account credentials')
    }

    const auth = new google.auth.JWT({
      email: config.clientEmail,
      key: config.privateKey.replace(/\\n/g, '\n'),
      scopes: [
        'https://www.googleapis.com/auth/drive.file',
        'https://www.googleapis.com/auth/drive'
      ]
    })

    const drive = google.drive({ version: 'v3', auth })

    const uploaded: string[] = []

    // Bull retries the whole job, so skip files that an earlier attempt already uploaded.
    const uploadOnce = async (
      name: string,
      createMedia: () => { mimeType?: string; body: any }
    ) => {
      const escape = (value: string) => value.replace(/\\/g, '\\\\').replace(/'/g, "\\'")
      const existing = await drive.files.list({
        q: `name = '${escape(name)}' and '${escape(config.folderId)}' in parents and trashed = false`,
        fields: 'files(id)',
        pageSize: 1
      })

      if (!existing.data.files?.length) {
        await drive.files.create({
          requestBody: { name, parents: [config.folderId] },
          media: createMedia()
        })
      }

      uploaded.push(name)
    }

    // 1. Upload Submission Summary as a structured JSON file
    const summaryData = {
      formId: form.id,
      formName: form.name,
      submissionId: submission.id,
      submittedAt: new Date().toISOString(),
      answers: submission.answers,
      hiddenFields: submission.hiddenFields,
      variables: submission.variables
    }
    const safeFormName = (form.name || 'form').replace(/[^a-zA-Z0-9_-]/g, '_')

    await uploadOnce(`Submission_${safeFormName}_${submission.id}.json`, () => ({
      mimeType: 'application/json',
      body: Readable.from([JSON.stringify(summaryData, null, 2)])
    }))

    // 2. Upload any uploaded file attachments
    const fileAnswers =
      submission.answers?.filter(
        a => a.kind === FieldKindEnum.FILE_UPLOAD && helper.isValid(a.value)
      ) || []

    for (const fileAnswer of fileAnswers) {
      let fileUrl = ''
      let filename = 'attachment'

      if (typeof fileAnswer.value === 'string' && helper.isURL(fileAnswer.value)) {
        fileUrl = fileAnswer.value
      } else if (fileAnswer.value && typeof fileAnswer.value === 'object') {
        fileUrl = fileAnswer.value.url
        filename = fileAnswer.value.filename || 'attachment'
      }

      if (fileUrl) {
        // The field ID keeps same-named files from different questions apart.
        await uploadOnce(`${submission.id}_${fileAnswer.id}_${filename}`, () => ({
          body: got.stream(fileUrl, { timeout: 10_000 })
        }))
      }
    }

    return {
      endpointUrl: 'https://www.googleapis.com/upload/drive/v3/files',
      requestMethod: 'POST',
      requestPayload: { folderId: config.folderId, files: uploaded },
      responseStatus: 200
    }
  }
}
