import { HardhatRuntimeEnvironment } from 'hardhat/types'
import { DeployFunction } from 'hardhat-deploy/types'
import { ethers } from 'hardhat'

const deployUSDTPaymaster: DeployFunction = async function (hre: HardhatRuntimeEnvironment) {
  const provider = ethers.provider
  const from = await provider.getSigner().getAddress()

  const entrypoint = await hre.deployments.get('EntryPoint')

  const USDT_ADDRESS = '0xC3786d9b8c6d5f5A402360057564B3B6aBeF465E'
  const USDT_GAS_PRICE = 2000  // 0.002 USDT per gas unit — adjust as needed

  const ret = await hre.deployments.deploy('USDTPaymaster', {
    from,
    args: [entrypoint.address, USDT_ADDRESS, USDT_GAS_PRICE],
    gasLimit: 3e6,
    deterministicDeployment: false,
    log: true
  })

  console.log('==USDTPaymaster addr=', ret.address)
}

export default deployUSDTPaymaster