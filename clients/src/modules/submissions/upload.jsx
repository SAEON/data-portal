import { useState, useEffect, useRef } from 'react'
import {
  Box,
  Typography,
  Paper,
  TextField,
  Button,
  Divider,
  Alert,
  CircularProgress,
  LinearProgress,
  Stack,
  Link as MuiLink,
} from '@mui/material'
import { useParams, useNavigate } from 'react-router-dom'
import { PUBLIC_HTTP_ADDRESS } from '../../config'
import {
  Upload as UploadIcon,
  Link as LinkIcon,
  ChevronLeft as BackIcon,
  Cancel as CancelIcon,
} from '../../components/icons'

export default () => {
  const { id } = useParams()
  const navigate = useNavigate()
  const [submission, setSubmission] = useState(null)
  const [loadingSubmission, setLoadingSubmission] = useState(true)
  const [selectedFile, setSelectedFile] = useState(null)
  const [datasetUrl, setDatasetUrl] = useState('')
  const [uploadingFile, setUploadingFile] = useState(false)
  const [uploadProgress, setUploadProgress] = useState(0)
  const [uploadStatus, setUploadStatus] = useState('')
  const abortControllerRef = useRef(null)
  const [savingUrl, setSavingUrl] = useState(false)
  const [error, setError] = useState(null)
  const [success, setSuccess] = useState(null)

  useEffect(() => {
    setLoadingSubmission(true)
    fetch(`${PUBLIC_HTTP_ADDRESS}/submissions/${id}`, { credentials: 'include' })
      .then(res => res.json())
      .then(data => {
        if (!data.error) {
          setSubmission(data)
          if (data.dataset_url) {
            setDatasetUrl(data.dataset_url)
          }
        }
      })
      .catch(err => console.error('Error fetching submission details:', err))
      .finally(() => setLoadingSubmission(false))
  }, [id])

  const handleFileChange = e => {
    if (e.target.files && e.target.files[0]) {
      setSelectedFile(e.target.files[0])
      setUploadProgress(0)
      setUploadStatus('')
      setError(null)
    }
  }

  const handleCancelUpload = () => {
    if (abortControllerRef.current) {
      abortControllerRef.current.abort()
      abortControllerRef.current = null
    }
    setUploadingFile(false)
    setUploadProgress(0)
    setUploadStatus('')
    setError('Upload cancelled.')
  }

  const CHUNK_SIZE = 20 * 1024 * 1024 // 20 MB chunk size

  const handleFileUpload = async e => {
    e.preventDefault()
    if (!selectedFile) {
      setError('Please select a file to upload.')
      return
    }

    setUploadingFile(true)
    setError(null)
    setSuccess(null)
    setUploadProgress(0)
    setUploadStatus('Initializing upload session...')

    const abortController = new AbortController()
    abortControllerRef.current = abortController

    const totalChunks = Math.max(1, Math.ceil(selectedFile.size / CHUNK_SIZE))
    const startTime = Date.now()

    try {
      // Step 1: Initialize chunked upload session
      const initRes = await fetch(`${PUBLIC_HTTP_ADDRESS}/submissions/${id}/upload/init`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: selectedFile.name,
          fileSize: selectedFile.size,
          chunkSize: CHUNK_SIZE,
          totalChunks,
        }),
        credentials: 'include',
        signal: abortController.signal,
      })

      const initData = await initRes.json()
      if (!initRes.ok || initData.error) {
        throw new Error(initData.error || `Failed to initialize upload (HTTP ${initRes.status})`)
      }

      const uploadId = initData.uploadId
      const directChunkUrl = initData.uploadUrl
      const directAuthToken = initData.token

      // Step 2: Upload each chunk sequentially with retry
      for (let i = 0; i < totalChunks; i++) {
        if (abortController.signal.aborted) {
          throw new Error('Upload cancelled')
        }

        const start = i * CHUNK_SIZE
        const end = Math.min(start + CHUNK_SIZE, selectedFile.size)
        const chunkBlob = selectedFile.slice(start, end)
        const chunkNum = i + 1

        let chunkSuccess = false
        let attempts = 0
        const maxAttempts = 3
        let lastErr = null

        while (!chunkSuccess && attempts < maxAttempts) {
          attempts++
          try {
            // Speed and ETA calculation
            const elapsedSeconds = Math.max(0.5, (Date.now() - startTime) / 1000)
            const uploadedBytes = start
            const speedBytesPerSec = uploadedBytes / elapsedSeconds
            const speedText =
              speedBytesPerSec > 1024 * 1024
                ? `${(speedBytesPerSec / (1024 * 1024)).toFixed(1)} MB/s`
                : `${Math.round(speedBytesPerSec / 1024)} KB/s`

            const remainingBytes = selectedFile.size - uploadedBytes
            const secondsRemaining =
              speedBytesPerSec > 0 ? Math.round(remainingBytes / speedBytesPerSec) : 0
            const etaText =
              secondsRemaining > 60
                ? `~${Math.ceil(secondsRemaining / 60)} min remaining`
                : `~${secondsRemaining}s remaining`

            setUploadStatus(
              `Uploading chunk ${chunkNum} of ${totalChunks} (${Math.round(
                (i / totalChunks) * 100
              )}%) • ${speedText} • ${etaText}`
            )

            let chunkUrl = `${PUBLIC_HTTP_ADDRESS}/submissions/${id}/upload/chunk`
            const headers = {
              'Content-Type': 'application/octet-stream',
              'x-upload-id': uploadId,
              'x-chunk-index': String(i),
              'x-total-chunks': String(totalChunks),
              'x-chunk-offset': String(start),
              'x-file-name': encodeURIComponent(selectedFile.name),
            }

            if (directChunkUrl) {
              chunkUrl = directChunkUrl
              if (directAuthToken) {
                headers['Authorization'] = `Bearer ${directAuthToken}`
              }
            }

            const chunkRes = await fetch(chunkUrl, {
              method: 'PUT',
              headers,
              body: chunkBlob,
              credentials: directChunkUrl ? 'omit' : 'include',
              signal: abortController.signal,
            })

            if (!chunkRes.ok) {
              const text = await chunkRes.text()
              throw new Error(text || `Chunk ${chunkNum} failed with HTTP status ${chunkRes.status}`)
            }

            chunkSuccess = true
            const currentProgress = Math.round(((i + 1) / totalChunks) * 100)
            setUploadProgress(currentProgress)
          } catch (err) {
            if (abortController.signal.aborted) {
              throw err
            }
            lastErr = err
            console.warn(`Retry chunk ${chunkNum} (attempt ${attempts}/${maxAttempts}):`, err.message)
            if (attempts < maxAttempts) {
              await new Promise(r => setTimeout(r, 1000 * attempts))
            }
          }
        }

        if (!chunkSuccess) {
          throw new Error(
            `Failed to upload chunk ${chunkNum} after ${maxAttempts} attempts: ${lastErr?.message}`
          )
        }
      }

      // Step 3: Finalize chunked upload session
      setUploadStatus('Assembling and finalizing dataset file on server...')
      const completeRes = await fetch(`${PUBLIC_HTTP_ADDRESS}/submissions/${id}/upload/complete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          uploadId,
          fileName: selectedFile.name,
          fileSize: selectedFile.size,
          totalChunks,
        }),
        credentials: 'include',
        signal: abortController.signal,
      })

      const completeData = await completeRes.json()
      if (!completeRes.ok || completeData.error) {
        throw new Error(
          completeData.error || `Failed to finalize upload (HTTP ${completeRes.status})`
        )
      }

      setUploadProgress(100)
      setUploadStatus('Upload complete!')
      setSuccess(`Dataset file "${selectedFile.name}" uploaded successfully!`)
      setTimeout(() => navigate(`/submit/${id}`), 1500)
    } catch (err) {
      if (err.name !== 'AbortError' && !abortController.signal.aborted) {
        setError(err.message || 'An error occurred during file upload.')
      }
    } finally {
      setUploadingFile(false)
      abortControllerRef.current = null
    }
  }

  const handleUrlSubmit = e => {
    e.preventDefault()
    if (!datasetUrl.trim()) return
    setSavingUrl(true)
    setError(null)
    setSuccess(null)

    fetch(`${PUBLIC_HTTP_ADDRESS}/submissions/${id}/dataset_url`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ dataset_url: datasetUrl }),
      credentials: 'include',
    })
      .then(res => res.json())
      .then(data => {
        if (data.error) throw new Error(data.error)
        setSuccess('Dataset URL linked successfully!')
        setTimeout(() => navigate(`/submit/${id}`), 1200)
      })
      .catch(err => setError(err.message))
      .finally(() => setSavingUrl(false))
  }

  const formatFileSize = bytes => {
    if (bytes === 0) return '0 Bytes'
    const k = 1024
    const sizes = ['Bytes', 'KB', 'MB', 'GB']
    const i = Math.floor(Math.log(bytes) / Math.log(k))
    return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i]
  }

  const existingFileName = submission?.dataset_file_name
  const existingUrl = submission?.dataset_url

  return (
    <Box sx={{ p: 3, maxWidth: 900, mx: 'auto' }}>
      <Button startIcon={<BackIcon />} onClick={() => navigate(`/submit/${id}`)} sx={{ mb: 2 }}>
        Back to Submission Details
      </Button>

      <Typography
        variant="h4"
        fontWeight="bold"
        gutterBottom
        sx={{ color: '#ffffff', textShadow: '0 2px 6px rgba(0,0,0,0.6)' }}
      >
        Upload Dataset / Link Resource
      </Typography>

      <Alert severity="info" sx={{ mb: 3 }}>
        Please upload either a <strong>dataset file</strong> OR a <strong>link (URL)</strong> to
        your dataset. In order to upload a folder, it must be zipped first. You can click Cancel and
        complete this step at a later stage—your metadata is already saved.
      </Alert>

      {/* EXISTING DATASET WARNING BANNER */}
      {existingFileName && (
        <Alert severity="warning" sx={{ mb: 3, borderRadius: 2 }}>
          <Typography variant="subtitle1" fontWeight="bold" gutterBottom>
            Currently Uploaded Dataset File: <code>{existingFileName}</code>
          </Typography>
          <Typography variant="body2">
            <strong>Warning:</strong> Uploading a new dataset file or providing a new link will
            overwrite the existing file (<code>{existingFileName}</code>).
          </Typography>
        </Alert>
      )}

      {existingUrl && !existingFileName && (
        <Alert severity="warning" sx={{ mb: 3, borderRadius: 2 }}>
          <Typography variant="subtitle1" fontWeight="bold" gutterBottom>
            Currently Linked Dataset URL:{' '}
            <MuiLink
              href={existingUrl}
              target="_blank"
              rel="noopener noreferrer"
              underline="hover"
              color="inherit"
            >
              {existingUrl}
            </MuiLink>
          </Typography>
          <Typography variant="body2">
            <strong>Warning:</strong> Uploading a new dataset file or providing a new link will
            overwrite the existing dataset URL.
          </Typography>
        </Alert>
      )}

      {error && (
        <Alert severity="error" sx={{ mb: 3 }}>
          {error}
        </Alert>
      )}

      {success && (
        <Alert severity="success" sx={{ mb: 3 }}>
          {success}
        </Alert>
      )}

      {loadingSubmission ? (
        <Box display="flex" justifyContent="center" py={6}>
          <CircularProgress />
        </Box>
      ) : (
        <Stack spacing={4}>
          {/* OPTION A: UPLOAD FILE */}
          <Paper sx={{ p: 4, borderRadius: 2 }}>
            <Box display="flex" alignItems="center" gap={1} mb={1}>
              <UploadIcon color="primary" />
              <Typography variant="h6" color="primary">
                Option A: Upload Dataset File
              </Typography>
            </Box>
            <Typography variant="caption" color="textSecondary" display="block" mb={2}>
              Upload your dataset directly to the platform. Large datasets or multi-file directories
              should be compressed into a single .zip or .tar.gz archive.
            </Typography>
            <Divider sx={{ mb: 3 }} />

            <Box component="form" onSubmit={handleFileUpload}>
              <Stack spacing={3}>
                <Box
                  sx={{
                    border: '2px dashed #1976d2',
                    borderRadius: 2,
                    p: 4,
                    textAlign: 'center',
                    bgcolor: 'rgba(25, 118, 210, 0.04)',
                    cursor: 'pointer',
                    '&:hover': { bgcolor: 'rgba(25, 118, 210, 0.08)' },
                  }}
                  onClick={() => document.getElementById('file-upload-input').click()}
                >
                  <input id="file-upload-input" type="file" hidden onChange={handleFileChange} />
                  <UploadIcon sx={{ fontSize: 48, color: '#1976d2', mb: 1 }} />
                  <Typography variant="subtitle1" fontWeight="bold">
                    {selectedFile ? selectedFile.name : 'Click or Drag File Here to Select'}
                  </Typography>
                  {selectedFile && (
                    <Typography variant="caption" color="textSecondary">
                      Size: {formatFileSize(selectedFile.size)}
                    </Typography>
                  )}
                  {!selectedFile && (
                    <Typography variant="caption" color="textSecondary" display="block">
                      Supports any file type (.zip, .csv, .netcdf, .nc, .geotiff, etc.)
                    </Typography>
                  )}
                </Box>

                {uploadingFile && (
                  <Box sx={{ width: '100%' }}>
                    <Box display="flex" justifyContent="space-between" alignItems="center" mb={1}>
                      <Typography variant="body2" color="textSecondary">
                        {uploadStatus}
                      </Typography>
                      <Typography variant="body2" fontWeight="bold" color="primary">
                        {uploadProgress}%
                      </Typography>
                    </Box>
                    <LinearProgress
                      variant="determinate"
                      value={uploadProgress}
                      sx={{ height: 10, borderRadius: 5 }}
                    />
                  </Box>
                )}

                <Box display="flex" justifyContent="flex-end" gap={2} alignItems="center">
                  {uploadingFile && (
                    <Button
                      variant="outlined"
                      color="error"
                      onClick={handleCancelUpload}
                      startIcon={<CancelIcon />}
                    >
                      Cancel Upload
                    </Button>
                  )}
                  <Button
                    variant="contained"
                    type="submit"
                    disabled={!selectedFile || uploadingFile}
                    startIcon={
                      uploadingFile ? (
                        <CircularProgress size={20} color="inherit" />
                      ) : (
                        <UploadIcon />
                      )
                    }
                  >
                    {uploadingFile ? `Uploading (${uploadProgress}%)` : 'Upload Dataset File'}
                  </Button>
                </Box>
              </Stack>
            </Box>
          </Paper>

          {/* OPTION B: DATASET LINK (URL) */}
          <Paper sx={{ p: 4, borderRadius: 2 }}>
            <Box display="flex" alignItems="center" gap={1} mb={1}>
              <LinkIcon color="primary" />
              <Typography variant="h6" color="primary">
                Option B: Link Dataset via URL
              </Typography>
            </Box>
            <Typography variant="caption" color="textSecondary" display="block" mb={2}>
              Alternatively, provide an accessible HTTP/FTP URL (e.g. Zenodo, Figshare,
              institutional repository) where the dataset files can be downloaded.
            </Typography>
            <Divider sx={{ mb: 3 }} />

            <Box component="form" onSubmit={handleUrlSubmit}>
              <Stack spacing={3}>
                <TextField
                  fullWidth
                  label="Dataset Download URL"
                  placeholder="https://example.org/dataset/download/data.zip"
                  value={datasetUrl}
                  onChange={e => setDatasetUrl(e.target.value)}
                />
                <Box display="flex" justifyContent="flex-end" gap={2}>
                  <Button
                    variant="contained"
                    type="submit"
                    disabled={!datasetUrl.trim() || savingUrl}
                    startIcon={
                      savingUrl ? <CircularProgress size={20} color="inherit" /> : <LinkIcon />
                    }
                  >
                    {savingUrl ? 'Saving Link...' : 'Save Dataset Link'}
                  </Button>
                </Box>
              </Stack>
            </Box>
          </Paper>

          {/* CANCEL ACTION */}
          <Box display="flex" justifyContent="flex-end">
            <Button variant="outlined" color="error" onClick={() => navigate(`/submit/${id}`)}>
              Cancel / Return to Details
            </Button>
          </Box>
        </Stack>
      )}
    </Box>
  )
}
