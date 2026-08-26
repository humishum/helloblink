import Foundation
import CoreBluetooth

private func hex(_ data: Data?) -> String {
    data?.map { String(format: "%02x", $0) }.joined() ?? "-"
}

private func properties(_ value: CBCharacteristicProperties) -> String {
    var names: [String] = []
    if value.contains(.broadcast) { names.append("broadcast") }
    if value.contains(.read) { names.append("read") }
    if value.contains(.writeWithoutResponse) { names.append("writeWithoutResponse") }
    if value.contains(.write) { names.append("write") }
    if value.contains(.notify) { names.append("notify") }
    if value.contains(.indicate) { names.append("indicate") }
    if value.contains(.authenticatedSignedWrites) { names.append("authenticatedSignedWrites") }
    if value.contains(.extendedProperties) { names.append("extendedProperties") }
    if value.contains(.notifyEncryptionRequired) { names.append("notifyEncryptionRequired") }
    if value.contains(.indicateEncryptionRequired) { names.append("indicateEncryptionRequired") }
    return names.joined(separator: ",")
}

private func valueString(_ value: Any?) -> String {
    guard let value else { return "-" }
    if let data = value as? Data { return "hex:\(hex(data))" }
    return String(describing: value)
}

final class Explorer: NSObject, CBCentralManagerDelegate, CBPeripheralDelegate {
    private var central: CBCentralManager!
    private let targetID: UUID
    private var target: CBPeripheral?
    private var finished = false

    init(targetID: UUID) {
        self.targetID = targetID
        super.init()
        central = CBCentralManager(delegate: self, queue: nil)
        DispatchQueue.main.asyncAfter(deadline: .now() + 25) { [weak self] in
            self?.finish(reason: "timeout")
        }
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        print("adapter state=\(central.state.rawValue) authorization=\(CBCentralManager.authorization.rawValue)")
        guard central.state == .poweredOn else { return }

        guard let peripheral = central.retrievePeripherals(withIdentifiers: [targetID]).first else {
            finish(reason: "target-not-in-CoreBluetooth-cache")
            return
        }
        target = peripheral
        peripheral.delegate = self
        print("connect id=\(peripheral.identifier.uuidString) name=\(peripheral.name ?? "-")")
        central.connect(peripheral, options: nil)
    }

    func centralManager(_ central: CBCentralManager, didConnect peripheral: CBPeripheral) {
        print("connected id=\(peripheral.identifier.uuidString) name=\(peripheral.name ?? "-")")
        peripheral.discoverServices(nil)
    }

    func centralManager(_ central: CBCentralManager, didFailToConnect peripheral: CBPeripheral, error: Error?) {
        print("connect-error \(error?.localizedDescription ?? "unknown")")
        finish(reason: "connect-failed")
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverServices error: Error?) {
        if let error { print("services-error \(error.localizedDescription)") }
        guard let services = peripheral.services else { return }
        for service in services {
            print("service uuid=\(service.uuid.uuidString) primary=\(service.isPrimary)")
            peripheral.discoverIncludedServices(nil, for: service)
            peripheral.discoverCharacteristics(nil, for: service)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverIncludedServicesFor service: CBService, error: Error?) {
        if let error { print("included-error service=\(service.uuid.uuidString) error=\(error.localizedDescription)") }
        for included in service.includedServices ?? [] {
            print("included parent=\(service.uuid.uuidString) uuid=\(included.uuid.uuidString)")
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverCharacteristicsFor service: CBService, error: Error?) {
        if let error { print("characteristics-error service=\(service.uuid.uuidString) error=\(error.localizedDescription)") }
        for characteristic in service.characteristics ?? [] {
            print("characteristic service=\(service.uuid.uuidString) uuid=\(characteristic.uuid.uuidString) properties=\(properties(characteristic.properties))")
            peripheral.discoverDescriptors(for: characteristic)
            if characteristic.properties.contains(.read) {
                peripheral.readValue(for: characteristic)
            }
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor characteristic: CBCharacteristic, error: Error?) {
        if let error {
            print("read-error uuid=\(characteristic.uuid.uuidString) error=\(error.localizedDescription)")
        } else {
            print("read uuid=\(characteristic.uuid.uuidString) value=\(hex(characteristic.value))")
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didDiscoverDescriptorsFor characteristic: CBCharacteristic, error: Error?) {
        if let error { print("descriptors-error uuid=\(characteristic.uuid.uuidString) error=\(error.localizedDescription)") }
        for descriptor in characteristic.descriptors ?? [] {
            print("descriptor characteristic=\(characteristic.uuid.uuidString) uuid=\(descriptor.uuid.uuidString)")
            peripheral.readValue(for: descriptor)
        }
    }

    func peripheral(_ peripheral: CBPeripheral, didUpdateValueFor descriptor: CBDescriptor, error: Error?) {
        if let error {
            print("descriptor-read-error uuid=\(descriptor.uuid.uuidString) error=\(error.localizedDescription)")
        } else {
            print("descriptor-read uuid=\(descriptor.uuid.uuidString) value=\(valueString(descriptor.value))")
        }
    }

    private func finish(reason: String) {
        guard !finished else { return }
        finished = true
        if let target { central.cancelPeripheralConnection(target) }
        print("done reason=\(reason)")
        fflush(stdout)
        CFRunLoopStop(CFRunLoopGetMain())
    }
}

guard CommandLine.arguments.count == 2, let targetID = UUID(uuidString: CommandLine.arguments[1]) else {
    fputs("usage: ble_gatt COREBLUETOOTH-UUID\n", stderr)
    exit(2)
}

let explorer = Explorer(targetID: targetID)
withExtendedLifetime(explorer) {
    CFRunLoopRun()
}
