/** Koneksi printer thermal dari browser: WebSerial, WebUSB, atau Web Bluetooth (BLE). */
export type Transport = 'serial' | 'usb' | 'bluetooth'

export interface PrinterConfig {
  transport: Transport | null
  baudRate: number
  autoPrint: boolean
  label: string
  usb?: { vendorId: number; productId: number }
  serial?: { vendorId?: number; productId?: number }
}

const KEY = 'kilatpos:printer'
const DEFAULT: PrinterConfig = { transport: null, baudRate: 9600, autoPrint: true, label: '' }

/** Disimpan per perangkat (printer menempel pada perangkat, bukan akun). */
export function readPrinterConfig(): PrinterConfig {
  try {
    return { ...DEFAULT, ...JSON.parse(localStorage.getItem(KEY) ?? '{}') }
  } catch {
    return DEFAULT
  }
}
export function savePrinterConfig(patch: Partial<PrinterConfig>): PrinterConfig {
  const next = { ...readPrinterConfig(), ...patch }
  localStorage.setItem(KEY, JSON.stringify(next))
  return next
}

export const transportSupported = (t: Transport): boolean =>
  typeof navigator !== 'undefined' && (t === 'serial' ? 'serial' in navigator : t === 'usb' ? 'usb' in navigator : 'bluetooth' in navigator)

const BLE_SERVICES = [
  '000018f0-0000-1000-8000-00805f9b34fb',
  '0000ff00-0000-1000-8000-00805f9b34fb',
  'e7810a71-73ae-499d-8c15-faa9aef0c3f2',
  '49535343-fe7d-4ae5-8fa9-9fafd205e455',
]

interface Connection {
  write: (data: Uint8Array) => Promise<void>
  close: () => Promise<void>
}
let connection: Connection | null = null
let bleDevice: BluetoothDevice | null = null

async function openSerial(port: SerialPort, baudRate: number): Promise<Connection> {
  await port.open({ baudRate })
  return {
    write: async (data) => {
      const writer = port.writable!.getWriter()
      try {
        await writer.write(data)
      } finally {
        writer.releaseLock()
      }
    },
    close: () => port.close(),
  }
}

async function openUsb(device: USBDevice): Promise<Connection> {
  await device.open()
  if (!device.configuration) await device.selectConfiguration(1)
  for (const iface of device.configuration!.interfaces) {
    const endpoint = iface.alternate.endpoints.find((e) => e.direction === 'out' && e.type === 'bulk')
    if (!endpoint) continue
    await device.claimInterface(iface.interfaceNumber)
    return {
      write: async (data) => {
        const result = await device.transferOut(endpoint.endpointNumber, new Uint8Array(data))
        if (result.status !== 'ok') throw new Error(`USB: ${result.status}`)
      },
      close: () => device.close(),
    }
  }
  await device.close()
  throw new Error('Perangkat USB ini tidak punya jalur cetak.')
}

async function openBluetooth(device: BluetoothDevice): Promise<Connection> {
  const server = await device.gatt!.connect()
  for (const service of await server.getPrimaryServices()) {
    for (const c of await service.getCharacteristics()) {
      const noResponse = c.properties.writeWithoutResponse
      if (!noResponse && !c.properties.write) continue
      return {
        write: async (data) => {
          for (let i = 0; i < data.length; i += 100) {
            const chunk = new Uint8Array(data.slice(i, i + 100))
            if (noResponse) await c.writeValueWithoutResponse(chunk)
            else await c.writeValueWithResponse(chunk)
            await new Promise((r) => setTimeout(r, 20))
          }
        },
        close: async () => device.gatt?.disconnect(),
      }
    }
  }
  server.disconnect()
  throw new Error('Printer Bluetooth tidak dikenali (hanya BLE). Untuk Bluetooth klasik, pairing di OS lalu pilih Serial.')
}

export async function disconnectPrinter(): Promise<void> {
  const c = connection
  connection = null
  await c?.close().catch(() => undefined)
}

/** Harus dipanggil dari klik pengguna: browser menampilkan daftar perangkat. */
export async function pairPrinter(transport: Transport, baudRate: number): Promise<PrinterConfig> {
  if (!transportSupported(transport)) throw new Error('Browser ini tidak mendukung koneksi tersebut. Pakai Chrome/Edge lewat HTTPS.')
  await disconnectPrinter()
  if (transport === 'serial') {
    const port = await navigator.serial.requestPort()
    connection = await openSerial(port, baudRate)
    const info = port.getInfo()
    return savePrinterConfig({ transport, baudRate, label: 'Printer Serial', serial: { vendorId: info.usbVendorId, productId: info.usbProductId } })
  }
  if (transport === 'usb') {
    const device = await navigator.usb.requestDevice({ filters: [{ classCode: 7 }] })
    connection = await openUsb(device)
    return savePrinterConfig({ transport, baudRate, label: device.productName || 'Printer USB', usb: { vendorId: device.vendorId, productId: device.productId } })
  }
  bleDevice = await navigator.bluetooth.requestDevice({ acceptAllDevices: true, optionalServices: BLE_SERVICES })
  connection = await openBluetooth(bleDevice)
  return savePrinterConfig({ transport, baudRate, label: bleDevice.name || 'Printer Bluetooth' })
}

/** Sambung ulang ke printer yang sudah diizinkan, tanpa dialog. */
async function reconnect(config: PrinterConfig): Promise<Connection> {
  if (!config.transport) throw new Error('Printer belum dipasangkan. Buka Pengaturan > Printer.')
  if (!transportSupported(config.transport)) throw new Error('Browser ini tidak mendukung printer langsung.')
  if (config.transport === 'serial') {
    const ports = await navigator.serial.getPorts()
    const port = ports.find((p) => p.getInfo().usbVendorId === config.serial?.vendorId && p.getInfo().usbProductId === config.serial?.productId)
    if (port) return openSerial(port, config.baudRate)
  } else if (config.transport === 'usb') {
    const device = (await navigator.usb.getDevices()).find((d) => d.vendorId === config.usb?.vendorId && d.productId === config.usb?.productId)
    if (device) return openUsb(device)
  } else if (bleDevice) {
    return openBluetooth(bleDevice)
  }
  throw new Error('Printer tidak ditemukan. Nyalakan printer atau pasangkan ulang.')
}

function withTimeout<T>(promise: Promise<T>, ms = 15_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Printer tidak merespons.')), ms)
    promise.then(resolve, reject).finally(() => clearTimeout(timer))
  })
}

let queue: Promise<unknown> = Promise.resolve()

/** Kirim byte ke printer; pekerjaan diantrekan agar tidak saling menimpa. */
export function sendToPrinter(data: Uint8Array): Promise<void> {
  const job = queue.then(async () => {
    try {
      connection ??= await withTimeout(reconnect(readPrinterConfig()))
      await withTimeout(connection.write(data))
    } catch (e) {
      void disconnectPrinter()
      throw e
    }
  })
  queue = job.catch(() => undefined)
  return job
}
