import Foundation
import CoreBluetooth

private func hex(_ data: Data?) -> String? {
    data?.map { String(format: "%02x", $0) }.joined()
}

private func stateName(_ state: CBManagerState) -> String {
    switch state {
    case .unknown: return "unknown"
    case .resetting: return "resetting"
    case .unsupported: return "unsupported"
    case .unauthorized: return "unauthorized"
    case .poweredOff: return "poweredOff"
    case .poweredOn: return "poweredOn"
    @unknown default: return "future(\(state.rawValue))"
    }
}

final class Scanner: NSObject, CBCentralManagerDelegate {
    private var central: CBCentralManager!
    private let seconds: TimeInterval
    private let serviceFilter: [CBUUID]?
    private var stopping = false
    private var discoveries: [UUID: [String: Any]] = [:]

    init(seconds: TimeInterval, serviceFilter: [CBUUID]?) {
        self.seconds = seconds
        self.serviceFilter = serviceFilter
        super.init()
        central = CBCentralManager(delegate: self, queue: nil)
    }

    func centralManagerDidUpdateState(_ central: CBCentralManager) {
        print("adapter state=\(stateName(central.state)) authorization=\(CBCentralManager.authorization.rawValue)")
        guard central.state == .poweredOn else {
            if central.state != .unknown && central.state != .resetting {
                CFRunLoopStop(CFRunLoopGetMain())
            }
            return
        }

        print("scan start seconds=\(Int(seconds))")
        central.scanForPeripherals(withServices: serviceFilter, options: [
            CBCentralManagerScanOptionAllowDuplicatesKey: false
        ])
        DispatchQueue.main.asyncAfter(deadline: .now() + seconds) { [weak self] in
            self?.stop()
        }
    }

    func centralManager(
        _ central: CBCentralManager,
        didDiscover peripheral: CBPeripheral,
        advertisementData: [String: Any],
        rssi RSSI: NSNumber
    ) {
        let localName = advertisementData[CBAdvertisementDataLocalNameKey] as? String
        let services = (advertisementData[CBAdvertisementDataServiceUUIDsKey] as? [CBUUID])?
            .map(\.uuidString).joined(separator: ",")
        let overflow = (advertisementData[CBAdvertisementDataOverflowServiceUUIDsKey] as? [CBUUID])?
            .map(\.uuidString).joined(separator: ",")
        let solicited = (advertisementData[CBAdvertisementDataSolicitedServiceUUIDsKey] as? [CBUUID])?
            .map(\.uuidString).joined(separator: ",")
        let manufacturer = hex(advertisementData[CBAdvertisementDataManufacturerDataKey] as? Data)
        let txPower = advertisementData[CBAdvertisementDataTxPowerLevelKey] as? NSNumber
        let connectable = advertisementData[CBAdvertisementDataIsConnectable] as? NSNumber
        let serviceData = (advertisementData[CBAdvertisementDataServiceDataKey] as? [CBUUID: Data])?
            .map { "\($0.key.uuidString):\(hex($0.value) ?? "")" }
            .sorted().joined(separator: ",")

        var item = discoveries[peripheral.identifier] ?? [:]
        item["id"] = peripheral.identifier.uuidString
        if let name = peripheral.name { item["name"] = name }
        if let localName { item["localName"] = localName }
        item["rssi"] = max(item["rssi"] as? Int ?? -127, RSSI.intValue)
        if let connectable { item["connectable"] = connectable.stringValue }
        if let txPower { item["txPower"] = txPower.stringValue }
        if let services { item["services"] = services }
        if let overflow { item["overflow"] = overflow }
        if let solicited { item["solicited"] = solicited }
        if let manufacturer { item["manufacturer"] = manufacturer }
        if let serviceData { item["serviceData"] = serviceData }
        discoveries[peripheral.identifier] = item
    }

    private func stop() {
        guard !stopping else { return }
        stopping = true
        central.stopScan()
        for item in discoveries.values.sorted(by: { ($0["rssi"] as? Int ?? -127) > ($1["rssi"] as? Int ?? -127) }) {
            let fields: [String] = [
                "found",
                "id=\(item["id"] ?? "-")",
                "name=\(item["name"] ?? "-")",
                "localName=\(item["localName"] ?? "-")",
                "rssi=\(item["rssi"] ?? "-")",
                "connectable=\(item["connectable"] ?? "-")",
                "txPower=\(item["txPower"] ?? "-")",
                "services=\(item["services"] ?? "-")",
                "overflow=\(item["overflow"] ?? "-")",
                "solicited=\(item["solicited"] ?? "-")",
                "manufacturer=\(item["manufacturer"] ?? "-")",
                "serviceData=\(item["serviceData"] ?? "-")"
            ]
            print(fields.joined(separator: "\t"))
        }
        print("scan stop")
        fflush(stdout)
        CFRunLoopStop(CFRunLoopGetMain())
    }
}

let seconds = CommandLine.arguments.dropFirst().first.flatMap(TimeInterval.init) ?? 20
let filter = CommandLine.arguments.dropFirst(2).first.map { [CBUUID(string: $0)] }
let scanner = Scanner(seconds: seconds, serviceFilter: filter)
withExtendedLifetime(scanner) {
    CFRunLoopRun()
}
