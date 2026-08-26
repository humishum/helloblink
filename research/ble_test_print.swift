import CoreBluetooth
import Foundation

private let serviceUUID = CBUUID(string: "49535343-FE7D-4AE5-8FA9-9FAFD205E455")
private let writeUUID = CBUUID(string: "49535343-8841-43F4-A8D4-ECBE34729BB3")
private let rowBytes = 48
private let height = 64
private let chunkSize = 182

private func diagnosticRaster() -> Data {
    var pixels = [UInt8](repeating: 0, count: rowBytes * height)

    func setBlack(x: Int, y: Int) {
        guard x >= 0, x < rowBytes * 8, y >= 0, y < height else { return }
        pixels[y * rowBytes + x / 8] |= UInt8(0x80 >> (x % 8))
    }

    // A thin border and eight tone blocks make orientation, width, and missing
    // BLE chunks visible while consuming only about 8 mm of paper.
    for x in 0..<(rowBytes * 8) {
        setBlack(x: x, y: 0)
        setBlack(x: x, y: height - 1)
    }
    for y in 0..<height {
        setBlack(x: 0, y: y)
        setBlack(x: rowBytes * 8 - 1, y: y)
    }
    for block in 0..<8 {
        let startX = 8 + block * 46
        for y in 12..<52 {
            for x in startX..<(startX + 36) where (x + y) % 8 <= block {
                setBlack(x: x, y: y)
            }
        }
    }

    let commands: [UInt8] = [
        0x1d, 0x49, 0xf0, 0x0f, // medium density
        0x1d, 0x49, 0xf8, 0x01, // one copy
        0x1b, 0x40,             // initialize
        0x1d, 0x76, 0x30, 0x00,
        UInt8(rowBytes), 0x00,
        UInt8(height & 0xff), UInt8((height >> 8) & 0xff),
    ]
    return Data(commands + pixels)
}

final class TestPrinter: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private let targetID: UUID
    private var central: CBCentralManager!
    private var peripheral: CBPeripheral?
    private var writeCharacteristic: CBCharacteristic?
    private var payload = diagnosticRaster()
    private var offset = 0
    private var finished = false

    init(targetID: UUID) {
        self.targetID = targetID
        super.init()
        central = CBCentralManager(delegate: self, queue: nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + 25) { [weak self] in
            self?.finish("timeout", exitCode: 1)
        }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        guard central.state == .poweredOn else { return }
        guard let target = central.retrievePeripherals(withIdentifiers: [targetID]).first else {
            finish("target-not-cached", exitCode: 1)
            return
        }
        peripheral = target
        target.delegate = self
        print("connecting name=\(target.name ?? "-") id=\(target.identifier.uuidString)")
        central.connect(target, options: nil)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        print("connected")
        peripheral.discoverServices([serviceUUID])
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        finish("connect-failed: \(error?.localizedDescription ?? "unknown")", exitCode: 1)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        if let error {
            finish("service-discovery-failed: \(error.localizedDescription)", exitCode: 1)
            return
        }
        guard let service = peripheral.services?.first(where: { $0.uuid == serviceUUID }) else {
            finish("print-service-not-found", exitCode: 1)
            return
        }
        peripheral.discoverCharacteristics([writeUUID], for: service)
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        if let error {
            finish("characteristic-discovery-failed: \(error.localizedDescription)", exitCode: 1)
            return
        }
        guard let characteristic = service.characteristics?.first(where: { $0.uuid == writeUUID }) else {
            finish("print-characteristic-not-found", exitCode: 1)
            return
        }
        writeCharacteristic = characteristic
        print("sending bytes=\(payload.count) chunk=\(chunkSize)")
        sendNextChunk()
    }

    private func sendNextChunk() {
        guard let peripheral, let writeCharacteristic else { return }
        guard offset < payload.count else {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { [weak self] in
                peripheral.writeValue(Data([0x0a, 0x0a, 0x0a, 0x0a]), for: writeCharacteristic, type: .withoutResponse)
                DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) {
                    self?.finish("test-print-sent", exitCode: 0)
                }
            }
            return
        }

        let end = min(offset + chunkSize, payload.count)
        peripheral.writeValue(payload.subdata(in: offset..<end), for: writeCharacteristic, type: .withoutResponse)
        offset = end
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.04) { [weak self] in
            self?.sendNextChunk()
        }
    }

    private func finish(_ reason: String, exitCode: Int32) {
        guard !finished else { return }
        finished = true
        if let peripheral { central.cancelPeripheralConnection(peripheral) }
        print("done reason=\(reason)")
        fflush(stdout)
        if exitCode == 0 {
            CFRunLoopStop(CFRunLoopGetMain())
        } else {
            exit(exitCode)
        }
    }
}

guard CommandLine.arguments.count == 2, let targetID = UUID(uuidString: CommandLine.arguments[1]) else {
    fputs("usage: ble_test_print COREBLUETOOTH-UUID\n", stderr)
    exit(2)
}

let printer = TestPrinter(targetID: targetID)
withExtendedLifetime(printer) {
    CFRunLoopRun()
}
